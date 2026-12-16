import { useState, useRef, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { resolveDocUrl } from "@/lib/docUrl";
import { useParams, Link, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { ArrowLeft, Send, Lock, FileText, Loader2, Save, AlertTriangle, Calendar, User, AtSign, CheckSquare, Trash2, GitMerge, Search, X, History, ArrowRight, RefreshCw, XCircle, DollarSign, Edit3, Clock, Mail, Paperclip, Download, Link2, Unlink, ChevronDown, CreditCard, Copy, CheckCircle2, ExternalLink, CheckCircle, PackageCheck, FolderOpen, Upload, Pencil } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { format } from "date-fns";
import { useAuth } from "@/_core/hooks/useAuth";
import CopyableRef from "@/components/CopyableRef";
import CountrySelect from "@/components/CountrySelect";
import TaskFormDialog from "./TaskFormDialog";
import AmendmentMessageThread from "@/components/AmendmentMessageThread";
import { ReimbursementAwaitingAgentDialog } from "@/components/ReimbursementAwaitingAgentDialog";
import { BookingAgentReassignment } from "@/components/BookingAgentReassignment";
import {
  hasOutstandingAmendmentAction,
  hasOutstandingRefundAction,
  hasOutstandingReimbursementAction,
} from "./booking-overview-status";

const STAGES = [
  "New Booking", "Creating own PTS file", "Incomplete Booking", "Query",
  "Reimb Docs Missing", "Urgent/Reimb", "T/O Package", "DP",
  "Added to PTS", "Commission Ready for Review", "Commission Claimable", "Commission Claimed", "Commission Due for Payment", "Commission Paid",
  "Cancelled", "Holding Accounts",
];

const STAGES_REQUIRING_PAYMENT_DATE = [
  "Added to PTS",
  "Commission Ready for Review",
  "Commission Claimable",
  "Commission Claimed",
  "Commission Due for Payment",
  "Commission Paid",
  "Holding Accounts",
];

type BookingActivityItem = {
  id: string;
  label: string;
  tone: "urgent" | "warning" | "info" | "success";
  icon: "cancellation" | "refund" | "amendment" | "reimbursement" | "document" | "task" | "review";
};

type BookingOverviewItem = {
  id: string;
  label: string;
  detail: string;
  tone: "urgent" | "warning" | "info" | "success";
  icon: BookingActivityItem["icon"] | "notes" | "history";
};

function BookingReference({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0">
        {value?.trim() ? (
          <CopyableRef value={value} label={`${label} ref`} className="max-w-full break-all text-left" />
        ) : (
          <button type="button" disabled aria-label={`${label} reference not set`} className="rounded border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground">Not set</button>
        )}
      </dd>
    </div>
  );
}

function openBookingEditor(targetId = "booking-edit-details") {
  const editor = document.getElementById("booking-edit-details");
  if (!(editor instanceof HTMLDetailsElement)) return;
  editor.open = true;
  requestAnimationFrame(() => {
    const target = document.getElementById(targetId);
    target?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  });
}

function BookingActivityBar({ items }: { items: BookingActivityItem[] }) {
  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const toneClass = {
    urgent: "border-red-200 bg-red-50 text-red-800 hover:bg-red-100",
    warning: "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100",
    info: "border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100",
    success: "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100",
  };
  const icon = (kind: BookingActivityItem["icon"]) => {
    const className = "h-3.5 w-3.5 shrink-0";
    if (kind === "cancellation") return <XCircle className={className} />;
    if (kind === "refund") return <DollarSign className={className} />;
    if (kind === "amendment") return <RefreshCw className={className} />;
    if (kind === "reimbursement") return <CreditCard className={className} />;
    if (kind === "task") return <CheckSquare className={className} />;
    if (kind === "review") return <AlertTriangle className={className} />;
    return <FileText className={className} />;
  };

  return (
    <section aria-label="Booking activity summary" className="rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs attention</span>
        {items.length === 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800">
            <CheckCircle2 className="h-3.5 w-3.5" /> No outstanding refund, amendment or reimbursement actions
          </span>
        ) : (
          items.map((item) => (
            <button
              type="button"
              key={`${item.id}-${item.label}`}
              onClick={() => scrollToSection(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[#B6DDD8] focus:ring-offset-1 ${toneClass[item.tone]}`}
              title={`View ${item.label.toLowerCase()}`}
            >
              {icon(item.icon)}
              {item.label}
              <ArrowRight className="h-3 w-3 opacity-70" />
            </button>
          ))
        )}
      </div>
    </section>
  );
}

function BookingWorkspaceOverview({
  currentStage,
  items,
}: {
  currentStage: string;
  items: BookingOverviewItem[];
}) {
  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const toneClass = {
    urgent: "border-red-100 bg-red-50 text-red-900 hover:border-red-200 hover:bg-red-100",
    warning: "border-amber-100 bg-amber-50 text-amber-900 hover:border-amber-200 hover:bg-amber-100",
    info: "border-sky-100 bg-sky-50 text-sky-900 hover:border-sky-200 hover:bg-sky-100",
    success: "border-emerald-100 bg-emerald-50 text-emerald-900 hover:border-emerald-200 hover:bg-emerald-100",
  };
  const icon = (kind: BookingOverviewItem["icon"]) => {
    const className = "h-4 w-4 shrink-0";
    if (kind === "cancellation") return <XCircle className={className} />;
    if (kind === "refund") return <DollarSign className={className} />;
    if (kind === "amendment") return <RefreshCw className={className} />;
    if (kind === "reimbursement") return <CreditCard className={className} />;
    if (kind === "document") return <FileText className={className} />;
    if (kind === "notes") return <Mail className={className} />;
    if (kind === "task") return <CheckSquare className={className} />;
    return <History className={className} />;
  };

  return (
    <aside aria-label="Booking quick overview" className="rounded-xl border border-border bg-card p-3 shadow-sm xl:sticky xl:top-5 xl:max-h-[calc(100vh-2.5rem)] xl:overflow-y-auto">
      <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
        <div className="portal-page-header">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Booking overview</p>
          <h2 className="mt-1 text-base font-semibold">Jump to what needs attention</h2>
        </div>
        <Badge variant="outline" className="max-w-28 truncate text-[10px]">{currentStage}</Badge>
      </div>
      <p className="py-2 text-xs leading-relaxed text-muted-foreground">Select a record to review its detail.</p>
      <div className="space-y-2">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => scrollToSection(item.id)}
            className={`group flex w-full items-center gap-3 rounded-lg border p-2 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-[#B6DDD8] focus:ring-offset-2 ${toneClass[item.tone]}`}
          >
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-white/80">{icon(item.icon)}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold leading-tight">{item.label}</span>
              <span className="mt-0.5 block truncate text-xs font-medium opacity-75">{item.detail}</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5" />
          </button>
        ))}
      </div>
    </aside>
  );
}

function CancellationRequestCard({
  cancellations,
  onAction,
}: {
  cancellations: any[];
  onAction: (cancellation: any) => void;
}) {
  if (cancellations.length === 0) return null;
  const pending = cancellations.filter((cancellation) => cancellation.status === "pending");

  return (
    <Card className={"portal-panel" + " " + (pending.length > 0 ? "border-red-200 shadow-sm" : "border-border shadow-sm")}>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <XCircle className={pending.length > 0 ? "h-5 w-5 text-red-600" : "h-5 w-5 text-muted-foreground"} />
          Cancellation requests
          {pending.length > 0 ? (
            <Badge className="border-red-200 bg-red-50 text-red-700 hover:bg-red-50">{pending.length} awaiting action</Badge>
          ) : (
            <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700">All actioned</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {cancellations.map((cancellation) => {
          const isPending = cancellation.status === "pending";
          return (
            <div key={cancellation.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${isPending ? "border-red-200 bg-red-50/60" : "border-border bg-muted/25"}`}>
              <div className="min-w-0">
                <p className={`text-sm font-semibold ${isPending ? "text-red-900" : "text-foreground"}`}>
                  {isPending ? "Cancellation request awaiting action" : "Cancellation request actioned"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Submitted {format(new Date(cancellation.confirmedAt), "dd MMM yyyy, HH:mm")}
                  {cancellation.processedAt ? ` · Actioned ${format(new Date(cancellation.processedAt), "dd MMM yyyy, HH:mm")}` : ""}
                </p>
              </div>
              {isPending ? (
                <Button size="sm" variant="destructive" onClick={() => onAction(cancellation)}>
                  <CheckCircle2 className="mr-1.5 h-4 w-4" /> Action request
                </Button>
              ) : (
                <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700">Actioned</Badge>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// Render note content with @mentions highlighted
function NoteContent({ content }: { content: string }) {
  // Split on @mentions AND markdown-style attachment links [Attachment: name](url)
  const parts = content.split(/(@[A-Za-z][A-Za-z0-9 ]*|\[Attachment:[^\]]+\]\([^)]+\))/g);
  return (
    <p className="whitespace-pre-wrap text-sm">
      {parts.map((part, i) => {
        if (part.startsWith("@")) {
          return (
            <span key={i} className="font-semibold rounded px-1" style={{ background: "#B6DDD8", color: "#414141" }}>
              {part}
            </span>
          );
        }
        // Match [Attachment: filename](url)
        const attachMatch = part.match(/^\[Attachment:\s*([^\]]+)\]\(([^)]+)\)$/);
        if (attachMatch) {
          const [, fileName, url] = attachMatch;
          return (
            <a
              key={i}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium underline-offset-2 hover:underline"
              style={{ color: "#25736F" }}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
              {fileName.trim()}
            </a>
          );
        }
        return part;
      })}
    </p>
  );
}

// ─── Payments Card ───────────────────────────────────────────────────────────

function PaymentsCard({ bookingId, booking }: { bookingId: number; booking: any }) {
  const utils = trpc.useUtils();
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState("");
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pendingEmailCapture, setPendingEmailCapture] = useState(false);
  const [capturedEmail, setCapturedEmail] = useState("");
  const [emailError, setEmailError] = useState("");

  const { data: links = [], isLoading } = trpc.payments.listForBooking.useQuery({ bookingId });

  const createLink = trpc.payments.createLink.useMutation({
    onSuccess: (data) => {
      setCreatedLink(data.payUrl);
      setAmount("");
      utils.payments.listForBooking.invalidate({ bookingId });
    },
    onError: (err) => toast.error(err.message || "Failed to create payment link"),
  });

  const cancelLink = trpc.payments.cancelLink.useMutation({
    onSuccess: () => {
      toast.success("Payment link cancelled");
      utils.payments.listForBooking.invalidate({ bookingId });
    },
    onError: (err) => toast.error(err.message || "Failed to cancel link"),
  });

  const manualMarkPaid = trpc.payments.manualMarkPaid.useMutation({
    onSuccess: () => {
      toast.success("Payment marked as paid");
      utils.payments.listForBooking.invalidate({ bookingId });
    },
    onError: (err) => toast.error(err.message || "Failed to mark as paid"),
  });

  function validateAmount(val: string) {
    if (!val) { setAmountError("Amount is required"); return false; }
    if (!/^\d+(\.\d{1,2})?$/.test(val)) { setAmountError("Enter a valid amount e.g. 150.00"); return false; }
    if (parseFloat(val) <= 0) { setAmountError("Amount must be greater than 0"); return false; }
    setAmountError("");
    return true;
  }

  function handleCreate() {
    if (!validateAmount(amount)) return;
    const clientEmail = booking?.clientEmail;
    if (!clientEmail) {
      setPendingEmailCapture(true);
      return;
    }
    createLink.mutate({ bookingId, amountPounds: amount, origin: window.location.origin });
  }

  function handleEmailCaptureAndCreate() {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!capturedEmail || !emailRegex.test(capturedEmail)) {
      setEmailError("Please enter a valid email address");
      return;
    }
    setEmailError("");
    // Save email to booking then create link
    saveEmailMutation.mutate({ bookingId, clientEmail: capturedEmail });
  }

  const saveEmailMutation = trpc.bookings.updateAdminFields.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      setPendingEmailCapture(false);
      createLink.mutate({ bookingId, amountPounds: amount, origin: window.location.origin });
    },
    onError: (err) => toast.error(err.message || "Failed to save email"),
  });

  function copyLink(url: string) {
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  function statusBadge(status: string) {
    const map: Record<string, { label: string; color: string; bg: string }> = {
      pending: { label: "Pending", color: "#92400e", bg: "#fef3c7" },
      paid: { label: "Paid", color: "#065f46", bg: "#d1fae5" },
      failed: { label: "Failed", color: "#991b1b", bg: "#fee2e2" },
      cancelled: { label: "Cancelled", color: "#374151", bg: "#f3f4f6" },
    };
    const s = map[status] ?? { label: status, color: "#374151", bg: "#f3f4f6" };
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium" style={{ color: s.color, background: s.bg }}>
        {s.label}
      </span>
    );
  }

  return (
    <Card className="portal-panel">
      <CardHeader className="pb-3">
        <CardTitle className="min-w-0 flex-wrap text-base flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CreditCard size={16} className="text-[#25736F]" />
            Payment Links
          </span>
          <Button size="sm" onClick={() => { setShowCreateModal(true); setCreatedLink(null); }} className="h-7 text-xs">
            + Generate Link
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && links.length === 0 && (
          <p className="text-sm text-muted-foreground italic">No payment links yet.</p>
        )}
        {links.map((link) => (
          <div key={link.id} className="border rounded-lg p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">£{(link.amountPence / 100).toFixed(2)}</span>
              {statusBadge(link.status)}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Ref: {link.orderRef}</span>
              {link.createdByName && <span>· by {link.createdByName}</span>}
              <span>· {new Date(link.createdAt).toLocaleDateString()}</span>
            </div>
            {link.paidAt && (
              <p className="text-xs text-emerald-600">Paid: {new Date(link.paidAt).toLocaleString()}</p>
            )}
            {link.status === "pending" && link.expiresAt && (
              <p className={`text-xs ${new Date() > new Date(link.expiresAt) ? "text-red-500 font-medium" : "text-muted-foreground"}`}>
                {new Date() > new Date(link.expiresAt) ? "Expired" : `Expires: ${new Date(link.expiresAt).toLocaleString()}`}
              </p>
            )}
            {link.ppsTransactionId && (
              <p className="text-xs text-muted-foreground font-mono">Txn: {link.ppsTransactionId}</p>
            )}
            {link.status === "pending" && (
              <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-xs gap-1"
                  onClick={() => copyLink(`${window.location.origin}/api/pay/${link.id}`)}
                >
                  <Copy size={11} /> Copy Link
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-xs gap-1 text-red-600 hover:text-red-700"
                  onClick={() => cancelLink.mutate({ linkId: link.id })}
                  disabled={cancelLink.isPending}
                >
                  <XCircle size={11} /> Cancel
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-xs gap-1 text-emerald-600 hover:text-emerald-700"
                  onClick={() => {
                    if (confirm("Mark this payment as paid?\n\nOnly use this if PPS confirmed the payment was successful but the portal wasn't updated automatically.")) {
                      manualMarkPaid.mutate({ linkId: link.id });
                    }
                  }}
                  disabled={manualMarkPaid.isPending}
                >
                  <CheckCircle size={11} /> Mark Paid
                </Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>

      {/* Create Payment Link Modal */}
      <Dialog open={showCreateModal} onOpenChange={(open) => { if (!open) { setShowCreateModal(false); setCreatedLink(null); setAmount(""); setAmountError(""); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard size={18} className="text-[#25736F]" />
              Generate Payment Link
            </DialogTitle>
            <DialogDescription>
              Enter the amount to charge. The PTS reference will be used as the order description.
            </DialogDescription>
          </DialogHeader>

          {createdLink ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 p-3 bg-emerald-50 border border-emerald-200 rounded-lg">
                <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                <p className="text-sm text-emerald-800 font-medium">Payment link created successfully. A confirmation email will be sent to {booking?.clientEmail}.</p>
              </div>
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Payment URL (share with client)</Label>
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
                  <Input value={createdLink} readOnly className="text-xs font-mono" />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => copyLink(createdLink)}
                    className="shrink-0"
                  >
                    {copied ? <CheckCircle2 size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => window.open(createdLink, "_blank")}
                    className="shrink-0"
                  >
                    <ExternalLink size={14} />
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button onClick={() => { setShowCreateModal(false); setCreatedLink(null); }}>Done</Button>
              </DialogFooter>
            </div>
          ) : pendingEmailCapture ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <span className="text-amber-600 mt-0.5">⚠</span>
                <div>
                  <p className="text-sm font-medium text-amber-900">Client email required</p>
                  <p className="text-xs text-amber-700 mt-0.5">A confirmation email will be sent to this address when payment is received. It will be saved to the booking for future links.</p>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="client-email">Client Email Address</Label>
                <Input
                  id="client-email"
                  type="email"
                  placeholder="client@example.com"
                  value={capturedEmail}
                  onChange={(e) => { setCapturedEmail(e.target.value); if (emailError) setEmailError(""); }}
                  onKeyDown={(e) => e.key === "Enter" && handleEmailCaptureAndCreate()}
                />
                {emailError && <p className="text-xs text-red-500">{emailError}</p>}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setPendingEmailCapture(false); setCapturedEmail(""); setEmailError(""); }}>Back</Button>
                <Button onClick={handleEmailCaptureAndCreate} disabled={saveEmailMutation.isPending || createLink.isPending}>
                  {(saveEmailMutation.isPending || createLink.isPending) ? <Loader2 size={14} className="animate-spin mr-2" /> : <CreditCard size={14} className="mr-2" />}
                  Save & Generate Link
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              {booking?.clientEmail && (
                <div className="flex items-center gap-2 p-2.5 bg-muted/50 rounded-lg text-xs text-muted-foreground">
                  <span className="text-emerald-600">✓</span>
                  Confirmation email will be sent to <strong className="text-foreground">{booking.clientEmail}</strong>
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="pay-amount">Amount (£)</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">£</span>
                  <Input
                    id="pay-amount"
                    className="pl-7"
                    placeholder="e.g. 1500.00"
                    value={amount}
                    onChange={(e) => { setAmount(e.target.value); if (amountError) validateAmount(e.target.value); }}
                    onKeyDown={(e) => e.key === "Enter" && handleCreate()}
                  />
                </div>
                {amountError && <p className="text-xs text-red-500">{amountError}</p>}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setShowCreateModal(false)}>Cancel</Button>
                <Button onClick={handleCreate} disabled={createLink.isPending}>
                  {createLink.isPending ? <Loader2 size={14} className="animate-spin mr-2" /> : <CreditCard size={14} className="mr-2" />}
                  Generate Link
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ─── Amendment Pipeline Card ─────────────────────────────────────────────────

const AMENDMENT_STAGES = ["To Do", "In Progress", "Actioned"] as const;
type AmendmentStage = (typeof AMENDMENT_STAGES)[number];
const AMENDMENT_STAGE_COLORS: Record<AmendmentStage, string> = {
  "To Do": "bg-yellow-100 text-yellow-800 border-yellow-300",
  "In Progress": "bg-blue-100 text-blue-800 border-blue-300",
  "Actioned": "bg-green-100 text-green-800 border-green-300",
};

function AmendmentPipelineCard({
  amendments,
  adminUsers,
  onUpdatePipeline,
  isPending,
}: {
  amendments: any[];
  adminUsers: any[];
  onUpdatePipeline: (amendmentId: number, data: { pipelineStage?: AmendmentStage; assignedToId?: number | null }) => void;
  isPending: boolean;
}) {
  if (amendments.length === 0) return null;
  return (
    <Card className="portal-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Edit3 size={16} style={{ color: '#7c3aed' }} />
          Amendments
          <Badge variant="secondary" className="ml-1">{amendments.length}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {amendments.map((a: any) => {
          const stage: AmendmentStage = (a.pipelineStage ?? "To Do") as AmendmentStage;
          return (
            <div key={a.id} className="border rounded-lg p-3 space-y-2">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{a.amendmentType ?? "Amendment"}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{a.details ?? a.reason ?? ""}</p>
                  <p className="text-xs text-muted-foreground">{a.createdAt ? format(new Date(a.createdAt), "d MMM yyyy") : ""}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {/* Stage selector */}
                  <Select
                    value={stage}
                    onValueChange={(v) => onUpdatePipeline(a.id, { pipelineStage: v as AmendmentStage })}
                    disabled={isPending}
                  >
                    <SelectTrigger className={`h-7 text-xs w-36 border font-medium ${AMENDMENT_STAGE_COLORS[stage]}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AMENDMENT_STAGES.map((s) => (
                        <SelectItem key={s} value={s} className="text-xs">{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {/* Assignee selector */}
                  <Select
                    value={a.assignedToId ? String(a.assignedToId) : "__unassigned__"}
                    onValueChange={(v) => onUpdatePipeline(a.id, { assignedToId: v === "__unassigned__" ? null : Number(v) })}
                    disabled={isPending}
                  >
                    <SelectTrigger className="h-7 text-xs w-36">
                      <SelectValue placeholder="Unassigned" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__unassigned__" className="text-xs">Unassigned</SelectItem>
                      {adminUsers.map((u: any) => (
                        <SelectItem key={u.id} value={String(u.id)} className="text-xs">{u.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <AmendmentMessageThread amendmentId={a.id} bookingId={a.bookingId} compact />
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// ─── Refund Pipeline Card ─────────────────────────────────────────────────────

const REFUND_STAGES = [
  "New Refund Request",
  "Acknowledged by Supplier",
  "Refund Sent to PTS",
  "Refund Received in JLT",
  "Refund Processed",
] as const;
type RefundStage = (typeof REFUND_STAGES)[number];
const REFUND_STAGE_COLORS: Record<RefundStage, string> = {
  "New Refund Request": "bg-red-100 text-red-800 border-red-300",
  "Acknowledged by Supplier": "bg-orange-100 text-orange-800 border-orange-300",
  "Refund Sent to PTS": "bg-yellow-100 text-yellow-800 border-yellow-300",
  "Refund Received in JLT": "bg-blue-100 text-blue-800 border-blue-300",
  "Refund Processed": "bg-green-100 text-green-800 border-green-300",
};

function RefundPipelineCard({
  refunds,
  adminUsers,
  onUpdatePipeline,
  isPending,
}: {
  refunds: any[];
  adminUsers: any[];
  onUpdatePipeline: (refundId: number, data: { pipelineStage?: RefundStage; assignedToId?: number | null }) => void;
  isPending: boolean;
}) {
  if (refunds.length === 0) return null;
  return (
    <Card className="portal-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <DollarSign size={16} style={{ color: '#0891b2' }} />
          Refunds
          <Badge variant="secondary" className="ml-1">{refunds.length}</Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {refunds.map((r: any) => {
          const stage: RefundStage = (r.pipelineStage ?? "New Refund Request") as RefundStage;
          return (
            <div key={r.id} className="border rounded-lg p-3 space-y-3">
              {/* Header row: type + pipeline controls */}
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold capitalize">{r.refundType ? r.refundType.replace(/_/g, ' ') : 'Refund'}</p>
                  <p className="text-xs text-muted-foreground">{r.createdAt ? format(new Date(r.createdAt), "d MMM yyyy") : ""}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <Select
                    value={stage}
                    onValueChange={(v) => onUpdatePipeline(r.id, { pipelineStage: v as RefundStage })}
                    disabled={isPending}
                  >
                    <SelectTrigger className={`h-7 text-xs w-44 border font-medium ${REFUND_STAGE_COLORS[stage]}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {REFUND_STAGES.map((s) => (
                        <SelectItem key={s} value={s} className="text-xs">{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={r.assignedToId ? String(r.assignedToId) : "__unassigned__"}
                    onValueChange={(v) => onUpdatePipeline(r.id, { assignedToId: v === "__unassigned__" ? null : Number(v) })}
                    disabled={isPending}
                  >
                    <SelectTrigger className="h-7 text-xs w-36">
                      <SelectValue placeholder="Unassigned" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__unassigned__" className="text-xs">Unassigned</SelectItem>
                      {adminUsers.map((u: any) => (
                        <SelectItem key={u.id} value={String(u.id)} className="text-xs">{u.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Refund reason */}
              {r.refundReason && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-0.5">Reason</p>
                  <p className="text-sm">{r.refundReason}</p>
                </div>
              )}

              {/* Steps taken */}
              {r.stepsTaken && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-0.5">Steps Taken</p>
                  <p className="text-sm whitespace-pre-wrap">{r.stepsTaken}</p>
                </div>
              )}

              {/* Amount to client */}
              {r.amountToClient != null && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-0.5">Amount to Client</p>
                  <p className="text-sm font-semibold">£{Number(r.amountToClient).toFixed(2)}</p>
                </div>
              )}

              {/* Per-supplier breakdown */}
              {r.suppliers?.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1">Supplier Breakdown</p>
                  <div className="space-y-1">
                    {r.suppliers.map((s: any, i: number) => (
                      <div key={i} className="flex justify-between text-xs bg-muted rounded px-2 py-1">
                        <span>{s.supplierName}</span>
                        <span className="font-medium">£{Number(s.amountDue).toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bank details (admin only — already decrypted by the API) */}
              {r.clientBankName && (
                <div className="border border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800 rounded p-2 space-y-1">
                  <p className="text-xs font-semibold text-green-700 dark:text-green-400">Client Bank Details</p>
                  <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">Account Name</p>
                      <p className="font-medium">{r.clientBankName}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Sort Code</p>
                      <p className="font-medium">{r.clientSortCode ?? '—'}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Account Number</p>
                      <p className="font-medium">{r.clientAccountNumber ?? '—'}</p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// ─── Linked Emails Card ──────────────────────────────────────────────────────

function LinkedEmailsCard({ bookingId }: { bookingId: number }) {
  const utils = trpc.useUtils();
  const { data: linkedEmails, isLoading } = trpc.inbox.getLinkedEmails.useQuery(
    { bookingId },
    { enabled: !isNaN(bookingId) }
  );

  const unlinkEmail = trpc.inbox.unlinkEmail.useMutation({
    onSuccess: () => {
      toast.success("Email unlinked.");
      utils.inbox.getLinkedEmails.invalidate({ bookingId });
    },
    onError: (e) => toast.error(e.message),
  });

  function handleDownloadEmail(email: NonNullable<typeof linkedEmails>[number]) {
    const dateStr = email.emailDate ? format(new Date(email.emailDate), "d MMM yyyy HH:mm") : "";
    const bodyContent = email.bodyHtml
      ? email.bodyHtml
      : `<pre style="font-family:sans-serif;white-space:pre-wrap;">${email.snippet || "(no body)"}</pre>`;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${email.subject || "Email"}</title><style>body{font-family:Arial,sans-serif;margin:0;padding:0}.email-header{background:#f5f5f5;border-bottom:2px solid #ddd;padding:16px 24px;margin-bottom:16px}.email-header h2{margin:0 0 8px;font-size:16px;color:#111}.email-header p{margin:2px 0;font-size:13px;color:#555}.email-body{padding:0 24px 24px}@media print{.email-header{break-inside:avoid}}</style></head><body><div class="email-header"><h2>${email.subject || "(no subject)"}</h2><p><strong>From:</strong> ${email.fromName || email.fromAddress}</p><p><strong>Date:</strong> ${dateStr}</p></div><div class="email-body">${bodyContent}</div></body></html>`;
    const printWin = window.open("", "_blank");
    if (!printWin) { toast.error("Pop-up blocked — please allow pop-ups to download emails as PDF."); return; }
    printWin.document.write(html);
    printWin.document.close();
    printWin.onload = () => { setTimeout(() => { printWin.focus(); printWin.print(); }, 400); };
    setTimeout(() => { if (!printWin.closed) { printWin.focus(); printWin.print(); } }, 1200);
    toast.success("Email opened — use Save as PDF.");
  }

  function handleDownloadAttachment(s3Url: string, filename: string) {
    const a = document.createElement("a");
    a.href = s3Url;
    a.download = filename;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
    toast.success(`Downloading: ${filename}`);
  }

  return (
    <Card className="portal-panel">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Mail size={16} style={{ color: '#25736F' }} />
          Linked Emails
          {linkedEmails && linkedEmails.length > 0 && (
            <Badge variant="secondary" className="ml-1">{linkedEmails.length}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && (!linkedEmails || linkedEmails.length === 0) && (
          <p className="text-sm text-muted-foreground">
            No emails are linked to this booking yet.
          </p>
        )}
        {linkedEmails && linkedEmails.length > 0 && (
          <div className="space-y-3">
            {linkedEmails.map((email) => (
              <div key={email.linkId} className="border rounded-lg p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate">{email.subject || "(no subject)"}</p>
                    <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground flex-wrap">
                      <span className="flex items-center gap-1">
                        <User size={10} />
                        {email.fromName || email.fromAddress}
                      </span>
                      {email.emailDate && (
                        <span className="flex items-center gap-1">
                          <Calendar size={10} />
                          {format(new Date(email.emailDate), "d MMM yyyy HH:mm")}
                        </span>
                      )}
                      {email.hasAttachments && (
                        <span className="flex items-center gap-1">
                          <Paperclip size={10} />
                          {email.s3Keys.length} attachment{email.s3Keys.length !== 1 ? "s" : ""}
                        </span>
                      )}
                      <span className="text-muted-foreground/60">Linked by {email.linkedByName ?? "unknown"}</span>
                    </div>
                    {email.note && (
                      <p className="text-xs text-muted-foreground mt-1 italic">{email.note}</p>
                    )}
                  </div>
                  <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1"
                      onClick={() => handleDownloadEmail(email)}
                      title="Download email as text"
                    >
                      <Download size={12} />
                      Email
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs gap-1 text-destructive hover:text-destructive"
                      onClick={() => unlinkEmail.mutate({ linkId: email.linkId })}
                      disabled={unlinkEmail.isPending}
                      title="Remove link"
                    >
                      <Unlink size={12} />
                    </Button>
                  </div>
                </div>
                {/* Attachment download chips */}
                {email.s3Keys.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {email.s3Keys.map((att) => (
                      <button
                        key={att.s3Key}
                        onClick={() => handleDownloadAttachment(att.s3Url, att.filename)}
                        className="flex items-center gap-1 text-xs bg-muted/50 hover:bg-muted rounded px-2 py-1 transition-colors"
                      >
                        <FileText size={10} className="text-muted-foreground" />
                        <span className="truncate max-w-[160px]">{att.filename}</span>
                        <Download size={10} className="text-muted-foreground" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ReducedMarginCard({ bookingId, booking }: { bookingId: number; booking: any }) {
  const utils = trpc.useUtils();
  const [reducedMarginFile, setReducedMarginFile] = useState<File | null>(null);
  const reducedMarginInputRef = useRef<HTMLInputElement>(null);
  const setReducedMarginApproved = trpc.bookings.setReducedMarginApproved.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      toast.success(booking.reducedMarginApproved ? 'Reduced margin approval removed' : 'Reduced margin approved');
    },
    onError: (e) => toast.error(e.message),
  });
  const uploadReducedMarginEvidence = trpc.bookings.uploadReducedMarginEvidence.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      setReducedMarginFile(null);
      toast.success('Evidence uploaded');
    },
    onError: (e) => toast.error(e.message),
  });
  const handleUploadEvidence = async () => {
    if (!reducedMarginFile) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64 = (e.target?.result as string).split(',')[1];
      await uploadReducedMarginEvidence.mutateAsync({ bookingId, fileBase64: base64, fileName: reducedMarginFile.name, mimeType: reducedMarginFile.type });
    };
    reader.readAsDataURL(reducedMarginFile);
  };
  return (
    <Card className="portal-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <AlertTriangle size={16} className="text-amber-500" />
          Reduced Margin
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium">Reduced margin approved</p>
            <p className="text-xs text-muted-foreground">Agent has been approved to price match below 6% margin</p>
            {booking.reducedMarginApproved && booking.reducedMarginApprovedAt && (
              <p className="text-xs text-muted-foreground mt-0.5">Approved {format(new Date(booking.reducedMarginApprovedAt), 'dd MMM yyyy HH:mm')}</p>
            )}
          </div>
          <Switch
            checked={!!booking.reducedMarginApproved}
            onCheckedChange={(checked) => setReducedMarginApproved.mutate({ bookingId, approved: checked })}
            disabled={setReducedMarginApproved.isPending}
          />
        </div>
        {booking.reducedMarginApproved && (
          <div className="space-y-2 pt-2 border-t">
            <Label className="text-xs">Evidence</Label>
            {booking.reducedMarginEvidenceUrl ? (
              <div className="flex items-center gap-2">
                <a href={booking.reducedMarginEvidenceUrl} target="_blank" rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-xs text-blue-600 hover:underline">
                  <FileText size={13} /> View uploaded evidence
                </a>
                <span className="text-xs text-muted-foreground">·</span>
                <button onClick={() => reducedMarginInputRef.current?.click()}
                  className="text-xs text-muted-foreground hover:text-foreground underline">Replace</button>
              </div>
            ) : (
              <p className="text-xs text-amber-600 flex items-center gap-1"><AlertTriangle size={12} /> No evidence uploaded yet</p>
            )}
            <div className="flex items-center gap-2 portal-action-row max-sm:flex-col max-sm:items-stretch">
              <input ref={reducedMarginInputRef} type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden"
                onChange={(e) => setReducedMarginFile(e.target.files?.[0] ?? null)} />
              {!reducedMarginFile && (
                <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8"
                  onClick={() => reducedMarginInputRef.current?.click()}>
                  <Upload size={12} /> {booking.reducedMarginEvidenceUrl ? 'Replace evidence' : 'Upload evidence'}
                </Button>
              )}
              {reducedMarginFile && (
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex items-center gap-2">
                  <span className="text-xs text-muted-foreground truncate max-w-[160px]">{reducedMarginFile.name}</span>
                  <Button size="sm" className="gap-1.5 text-xs h-8" style={{ background: '#25736F', color: '#FFFFFF' }}
                    onClick={handleUploadEvidence} disabled={uploadReducedMarginEvidence.isPending}>
                    {uploadReducedMarginEvidence.isPending ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                    Upload
                  </Button>
                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setReducedMarginFile(null)}>
                    <X size={12} />
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── F&F Voucher Admin Card ──────────────────────────────────────────────────
function FnfVoucherAdminCard({ bookingId, booking }: { bookingId: number; booking: any }) {
  const utils = trpc.useUtils();
  const removeFnfVoucher = trpc.fnf.removeFromBooking.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      toast.success('Friends & Family voucher removed — voucher returned to agent balance');
    },
    onError: (e: any) => toast.error(e.message || 'Failed to remove voucher'),
  });
  const applyFnfVoucher = trpc.fnf.applyToBooking.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      toast.success('Friends & Family voucher applied');
    },
    onError: (e: any) => toast.error(e.message || 'Failed to apply voucher'),
  });
  return (
    <Card className="portal-panel">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="#db2777" stroke="#db2777" strokeWidth="0"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          Friends &amp; Family Voucher
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium">Voucher applied</p>
            <p className="text-xs text-muted-foreground">
              {booking.fnfVoucherUsed
                ? 'A F&F voucher is active — agent is permitted to sell at NET rate. Remove to return the voucher to the agent.'
                : 'Apply a F&F voucher to allow this agent to sell at NET rate (bypasses 6% margin check).'}
            </p>
          </div>
          <Switch
            checked={!!booking.fnfVoucherUsed}
            onCheckedChange={(checked) => {
              if (checked) {
                applyFnfVoucher.mutate({ bookingId });
              } else {
                if (window.confirm('Remove the F&F voucher from this booking? The voucher will be returned to the agent.')) {
                  removeFnfVoucher.mutate({ bookingId });
                }
              }
            }}
            disabled={applyFnfVoucher.isPending || removeFnfVoucher.isPending}
          />
        </div>
        {booking.fnfVoucherUsed && (
          <div className="rounded-lg px-3 py-2 text-xs" style={{ background: '#fce7f3', color: '#9d174d' }}>
            ♥ NET rate selling is permitted on this booking
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminBookingDetail() {
  const { id } = useParams<{ id: string }>();
  const bookingId = Number(id);
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const search = useSearch();
  const fromParam = new URLSearchParams(search).get("from");
  const backHref = fromParam === "amendments" ? "/amendments/pipeline"
    : fromParam === "refunds" ? "/refunds/pipeline"
    : "/pipeline";
  const backLabel = fromParam === "amendments" ? "Amendment Pipeline"
    : fromParam === "refunds" ? "Refund Pipeline"
    : "Pipeline";

  const [sharedNote, setSharedNote] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [isSendingShared, setIsSendingShared] = useState(false);
  const [isSendingInternal, setIsSendingInternal] = useState(false);
  const [editPts, setEditPts] = useState("");
  const [editTopdog, setEditTopdog] = useState("");
  const [editCrmRef, setEditCrmRef] = useState("");
  const [editDestination, setEditDestination] = useState("");
  const [editPaymentDate, setEditPaymentDate] = useState("");
  const [editCommission, setEditCommission] = useState("");
  const [editGrossCost, setEditGrossCost] = useState("");
  const [editPassengers, setEditPassengers] = useState("");
  const [editNights, setEditNights] = useState("");
  const [editClientName, setEditClientName] = useState("");
  const [editClientEmail, setEditClientEmail] = useState("");
  const [editDepartureDate, setEditDepartureDate] = useState("");
  const [editBookedDate, setEditBookedDate] = useState("");
  const [isSavingDetails, setIsSavingDetails] = useState(false);
  const [detailsInitialised, setDetailsInitialised] = useState(false);
  const [pendingStage, setPendingStage] = useState<string | null>(null);
  const [stageSelectorOpen, setStageSelectorOpen] = useState(false);
  const stageSaveInFlight = useRef(false);
  const [showPaymentDateGuard, setShowPaymentDateGuard] = useState(false);
  const [showQueryDialog, setShowQueryDialog] = useState(false);
  const [queryMessage, setQueryMessage] = useState("");
  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showMergeDialog, setShowMergeDialog] = useState(false);
  const [showCommissionRecoveryConfirm, setShowCommissionRecoveryConfirm] = useState(false);
  const [showHistoricalCommissionPaid, setShowHistoricalCommissionPaid] = useState(false);
  const [historicalCommissionAmount, setHistoricalCommissionAmount] = useState("");
  const [historicalCommissionVat, setHistoricalCommissionVat] = useState("");
  const [historicalCommissionPaidDate, setHistoricalCommissionPaidDate] = useState("");
  const [historicalCommissionSourceNote, setHistoricalCommissionSourceNote] = useState("");
  const [historicalCommissionConfirmed, setHistoricalCommissionConfirmed] = useState(false);
  const [cancellationActionTarget, setCancellationActionTarget] = useState<any | null>(null);
  const [moveCancellationToCancelled, setMoveCancellationToCancelled] = useState(true);
  const [mergeTarget, setMergeTarget] = useState<{ id: number; clientName: string } | null>(null);
  const [mergeSearchQuery, setMergeSearchQuery] = useState("");
  const [awaitingReimbursementTarget, setAwaitingReimbursementTarget] = useState<any | null>(null);
  const [reimbursementDocumentMove, setReimbursementDocumentMove] = useState<{
    document: any;
    fromItem: any;
    targetItemId: string;
  } | null>(null);
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";

  // @mention state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionDropdownOpen, setMentionDropdownOpen] = useState(false);
  const [selectedMentionedAdmins, setSelectedMentionedAdmins] = useState<{ id: number; name: string }[]>([]);
  const [createMentionTasks, setCreateMentionTasks] = useState(true);
  const [expandedHistoryItems, setExpandedHistoryItems] = useState<Set<string>>(new Set());
  const internalTextareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: booking, isLoading } = trpc.bookings.byId.useQuery({ id: bookingId });
  const { data: orbitFinancialSync } = trpc.bookings.orbitFinancialSyncStatus.useQuery(
    { bookingId },
    { enabled: !!bookingId && isAdmin },
  );
  const { data: adminUsers = [] } = trpc.users.listAdmins.useQuery();
  const { data: bookingTasks = [] } = trpc.tasks.byBooking.useQuery({ bookingId }, { enabled: !!bookingId && isAdmin });
  const { data: bookingDocs = [] } = trpc.bookingDocs.list.useQuery({ bookingId }, { enabled: !!bookingId, staleTime: 0 });
  const { data: reimbDocs = [] } = trpc.bookings.listReimbDocs.useQuery({ bookingId }, { enabled: !!bookingId });
  const { data: reimbItems = [], refetch: refetchReimbItems } = trpc.reimbursements.getByBooking.useQuery({ bookingId }, { enabled: !!bookingId });
  const { data: reimbAuditLog = [] } = trpc.reimbursements.auditLog.useQuery({ bookingId }, { enabled: !!bookingId });
  const { data: stageHistory = [] } = trpc.bookings.pipelineHistory.useQuery({ bookingId }, { enabled: !!bookingId });
  const { data: amendments = [], refetch: refetchAmendments } = trpc.amendments.byBooking.useQuery({ bookingId }, { enabled: !!bookingId });
  const { data: refundsList = [], refetch: refetchRefunds } = trpc.refunds.byBookingAdmin.useQuery({ bookingId }, { enabled: !!bookingId });
  const updateAmendmentPipeline = trpc.amendments.updatePipeline.useMutation({
    onSuccess: () => { refetchAmendments(); toast.success('Amendment updated'); },
    onError: (e) => toast.error(e.message),
  });
  const updateRefundPipeline = trpc.refunds.updatePipeline.useMutation({
    onSuccess: () => { refetchRefunds(); toast.success('Refund updated'); },
    onError: (e) => toast.error(e.message),
  });
  const { data: cancellationsList = [] } = trpc.cancellations.byBooking.useQuery({ bookingId }, { enabled: !!bookingId });
  const markCancellationActioned = trpc.cancellations.markActioned.useMutation({
    onSuccess: async () => {
      setCancellationActionTarget(null);
      await Promise.all([
        utils.cancellations.byBooking.invalidate({ bookingId }),
        utils.bookings.byId.invalidate({ id: bookingId }),
        utils.bookings.all.invalidate(),
      ]);
      toast.success("Cancellation request actioned");
    },
    onError: (error) => toast.error(error.message || "Unable to action cancellation request"),
  });
  const refreshReimbursements = async () => {
    await Promise.all([
      refetchReimbItems(),
      utils.reimbursements.auditLog.invalidate({ bookingId }),
      utils.reimbursements.list.invalidate(),
      utils.reimbursements.dashboardStats.invalidate(),
      // Awaiting agent also creates a shared booking message. Refresh the open
      // conversation immediately so staff can see the full communication trail.
      utils.notes.list.invalidate({ bookingId }),
      utils.notes.allThreads.invalidate(),
    ]);
  };
  const updateReimbStatus = trpc.reimbursements.updateStatus.useMutation({
    onSuccess: () => { void refreshReimbursements(); toast.success('Reimbursement status updated'); },
    onError: (e) => toast.error(e.message),
  });
  const awaitReimbursementAgent = trpc.reimbursements.awaitAgent.useMutation({
    onSuccess: async () => {
      setAwaitingReimbursementTarget(null);
      await refreshReimbursements();
      toast.success('Request sent to the agent and reimbursement moved to Awaiting agent');
    },
    onError: (e) => toast.error(e.message),
  });
  const deleteReimbItem = trpc.reimbursements.deleteItem.useMutation({
    onSuccess: () => { void refreshReimbursements(); toast.success('Reimbursement item deleted'); },
    onError: (e) => toast.error(e.message),
  });
  const moveReimbursementDocument = trpc.reimbursements.moveItemDoc.useMutation({
    onSuccess: async () => {
      setReimbursementDocumentMove(null);
      await refreshReimbursements();
      toast.success('Document reassigned and recorded in reimbursement activity');
    },
    onError: (e) => toast.error(e.message),
  });
  const toggleSuppliersAndDocs = trpc.bookings.toggleSuppliersAndDocs.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      utils.bookings.all.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  // Populate editable fields once booking loads
  if (booking && !detailsInitialised) {
    setEditPts(booking.ptsRef ?? "");
    setEditTopdog(booking.topdogRef ?? "");
    setEditCrmRef((booking as any).crmRef ?? "");
    setEditDestination((booking as any).destination ?? "");
    setEditPaymentDate(booking.finalSupplierPaymentDate ? format(new Date(booking.finalSupplierPaymentDate), "yyyy-MM-dd") : "");
    setEditCommission(booking.expectedCommission ? String(booking.expectedCommission) : "");
    setEditGrossCost((booking as any).grossCost ? String((booking as any).grossCost) : "");
    setEditPassengers((booking as any).passengers != null ? String((booking as any).passengers) : "");
    setEditNights((booking as any).numberOfNights != null ? String((booking as any).numberOfNights) : "");
    setEditClientName(booking.clientName ?? "");
    setEditClientEmail((booking as any).clientEmail ?? "");
    setEditDepartureDate(booking.departureDate ? format(new Date(booking.departureDate), "yyyy-MM-dd") : "");
    setEditBookedDate((booking as any).bookedDate ? format(new Date((booking as any).bookedDate), "yyyy-MM-dd") : "");
    setDetailsInitialised(true);
  }

  const { data: allNotes = [], refetch: refetchNotes } = trpc.notes.list.useQuery({ bookingId });
  const { data: unreadData, isLoading: unreadLoading, isError: unreadError, refetch: refetchUnread } = trpc.notes.getUnreadCountForBooking.useQuery(
    { bookingId },
    { enabled: !!bookingId && isAdmin }
  );
  // Reuse the authorized receipt count. Merely viewing/jumping to notes never marks them read.
  const unreadAgentCount = isAdmin && !unreadLoading && !unreadError
    && typeof unreadData?.count === "number" && Number.isInteger(unreadData.count) && unreadData.count >= 0
    ? unreadData.count : undefined;
  const hasUnreadAgentMessages = unreadAgentCount !== undefined && unreadAgentCount > 0;
  const unreadStatusText = unreadAgentCount === undefined
    ? unreadLoading && !unreadError ? "Checking unread…" : "Unread unavailable"
    : hasUnreadAgentMessages ? `${unreadAgentCount} unread` : "";
  const { data: quickSearchResults = [] } = trpc.bookings.quickSearch.useQuery(
    { query: mergeSearchQuery },
    { enabled: mergeSearchQuery.length >= 2 }
  );
  const mergeSearchFiltered = (quickSearchResults as any[]).filter((r: any) => r.id !== bookingId);
  const sharedNotes = allNotes.filter(n => !n.isInternal);
  const internalNotes = allNotes.filter(n => n.isInternal);
  const mentionTasksByNote = new Map<number, any[]>();
  (bookingTasks as any[]).filter((task) => task.sourceNoteId).forEach((task) => {
    const tasksForNote = mentionTasksByNote.get(task.sourceNoteId) ?? [];
    tasksForNote.push(task);
    mentionTasksByNote.set(task.sourceNoteId, tasksForNote);
  });

  const addNote = trpc.notes.add.useMutation({
    onMutate: async (newNote) => {
      // Cancel any outgoing refetches
      await utils.notes.list.cancel({ bookingId });
      // Snapshot the previous value
      const previousNotes = utils.notes.list.getData({ bookingId });
      // Optimistically add the note
      utils.notes.list.setData({ bookingId }, (old: any) => [
        ...(old ?? []),
        {
          id: -Date.now(),
          bookingId,
          content: newNote.content,
          isInternal: newNote.isInternal,
          authorId: user?.id ?? 0,
          authorName: user?.name ?? 'You',
          authorRole: user?.role ?? 'admin',
          createdAt: new Date(),
          isReadByAdmin: true,
        },
      ]);
      return { previousNotes };
    },
    onError: (_err, _newNote, context) => {
      // Rollback on error
      if (context?.previousNotes) {
        utils.notes.list.setData({ bookingId }, context.previousNotes);
      }
    },
    onSettled: () => {
      utils.notes.list.invalidate({ bookingId });
      utils.tasks.byBooking.invalidate({ bookingId });
      utils.tasks.myOpenCount.invalidate();
    },
  });
  const markNotesRead = trpc.notes.markBookingNotesRead.useMutation({
    onSuccess: () => {
      // Refresh unread count on this booking
      refetchUnread();
      // Invalidate sidebar badge
      utils.notes.totalUnreadCount.invalidate();
      // Invalidate Messages tab threads
      utils.notes.allThreads.invalidate();
      // Invalidate Kanban unread badges
      utils.notes.unreadBookingIds.invalidate();
    },
  });
  const updateDetails = trpc.bookings.updateAdminFields.useMutation();
  const deleteBookingMutation = trpc.bookings.delete.useMutation();
  const mergeBookingMutation = trpc.bookings.merge.useMutation();
  const deleteReimbDocMutation = trpc.bookings.deleteReimbDoc.useMutation({
    onSuccess: () => utils.bookings.listReimbDocs.invalidate({ bookingId }),
    onError: (err) => toast.error(err.message || "Failed to delete document"),
  });
  const moveStage = trpc.bookings.moveStage.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      utils.bookings.all.invalidate();
      utils.bookings.pipelineHistory.invalidate({ bookingId });
    },
    onError: (err) => toast.error(err.message || "Failed to move booking"),
  });
  const restoreCommissionReview = trpc.bookings.restoreCommissionReview.useMutation({
    onSuccess: () => {
      setShowCommissionRecoveryConfirm(false);
      utils.bookings.byId.invalidate({ id: bookingId });
      utils.bookings.pipelineHistory.invalidate({ bookingId });
      utils.notes.list.invalidate({ bookingId });
      toast.success("Booking returned to Commission Ready for Review");
    },
    onError: (err) => toast.error(err.message || "Could not restore the commission review"),
  });
  const recordHistoricalCommissionPaid = trpc.commissionClaims.recordHistoricalPaid.useMutation({
    onSuccess: () => {
      setShowHistoricalCommissionPaid(false);
      setHistoricalCommissionSourceNote("");
      setHistoricalCommissionConfirmed(false);
      utils.bookings.byId.invalidate({ id: bookingId });
      utils.bookings.pipelineHistory.invalidate({ bookingId });
      utils.notes.list.invalidate({ bookingId });
      utils.commissionClaims.all.invalidate();
      toast.success("Historical commission payment recorded");
    },
    onError: (err) => toast.error(err.message || "Could not record the historical commission payment"),
  });

  // @mention: detect when user types @ in internal note
  const handleInternalNoteChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInternalNote(val);

    // Find the last @ before cursor
    const cursorPos = e.target.selectionStart ?? val.length;
    const textBeforeCursor = val.slice(0, cursorPos);
    const atMatch = textBeforeCursor.match(/@([A-Za-z][A-Za-z0-9 ]*)$/);
    if (atMatch) {
      setMentionQuery(atMatch[1]);
      setMentionDropdownOpen(true);
    } else if (textBeforeCursor.match(/@$/)) {
      setMentionQuery("");
      setMentionDropdownOpen(true);
    } else {
      setMentionDropdownOpen(false);
      setMentionQuery(null);
    }
  };

  const insertMention = (admin: { id: number; name: string }) => {
    const textarea = internalTextareaRef.current;
    if (!textarea) return;
    const cursorPos = textarea.selectionStart ?? internalNote.length;
    const textBeforeCursor = internalNote.slice(0, cursorPos);
    const textAfterCursor = internalNote.slice(cursorPos);
    // Replace the partial @mention with the full name
    const replaced = textBeforeCursor.replace(/@([A-Za-z][A-Za-z0-9 ]*)?$/, `@${admin.name} `);
    setInternalNote(replaced + textAfterCursor);
    setSelectedMentionedAdmins((current) => current.some((selected) => selected.id === admin.id)
      ? current
      : [...current, admin]);
    setMentionDropdownOpen(false);
    setMentionQuery(null);
    setTimeout(() => textarea.focus(), 0);
  };

  const filteredAdmins = adminUsers.filter(
    (a) => a.id !== user?.id && (mentionQuery === null || a.name.toLowerCase().startsWith(mentionQuery.toLowerCase()))
  );

  const openBookingStageSelector = () => {
    document.getElementById("booking-status")?.scrollIntoView({ behavior: "auto", block: "center" });
    setStageSelectorOpen(true);
  };

  const handleStageChange = (newStage: string) => {
    // For "Added to PTS": require BOTH ptsRef and finalSupplierPaymentDate
    const missingPtsRef = newStage === 'Added to PTS' && !booking?.ptsRef;
    const missingPayDate = STAGES_REQUIRING_PAYMENT_DATE.includes(newStage) && !booking?.finalSupplierPaymentDate;
    if (missingPtsRef || missingPayDate) {
      setPendingStage(newStage);
      setShowPaymentDateGuard(true);
      return;
    }
    if (newStage === "Query") {
      setPendingStage(newStage);
      setQueryMessage(`Hi ${booking?.clientName ? booking.clientName.split(" ")[0] : "there"},\n\nWe have a query regarding your booking. Please review the details and respond at your earliest convenience.\n\nThank you,\nJLT Group`);
      setShowQueryDialog(true);
      return;
    }
    moveStage.mutate({ bookingId, toStage: newStage });
  };

  const handleSendQueryAndMove = () => {
    if (!pendingStage) return;
    moveStage.mutate({ bookingId, toStage: pendingStage, queryMessage: queryMessage.trim() || undefined });
    setShowQueryDialog(false);
    setPendingStage(null);
    setQueryMessage("");
  };

  const openHistoricalCommissionPaid = () => {
    const expectedCommission = booking?.expectedCommission;
    setHistoricalCommissionAmount(
      expectedCommission === null || expectedCommission === undefined || expectedCommission === ""
        ? ""
        : Number(expectedCommission).toFixed(2),
    );
    setHistoricalCommissionVat("");
    setHistoricalCommissionPaidDate(format(new Date(), "yyyy-MM-dd"));
    setHistoricalCommissionSourceNote("");
    setHistoricalCommissionConfirmed(false);
    setShowHistoricalCommissionPaid(true);
  };

  const submitHistoricalCommissionPaid = () => {
    const grossAmount = Number(historicalCommissionAmount);
    const vatAmount = historicalCommissionVat.trim() === "" ? null : Number(historicalCommissionVat);
    if (!Number.isFinite(grossAmount) || grossAmount < 0) {
      toast.error("Enter a valid commission amount.");
      return;
    }
    if (vatAmount !== null && (!Number.isFinite(vatAmount) || vatAmount < 0)) {
      toast.error("Enter a valid VAT amount or leave it blank.");
      return;
    }
    if (!historicalCommissionPaidDate) {
      toast.error("Select the date the commission was paid.");
      return;
    }
    if (historicalCommissionSourceNote.trim().length < 3) {
      toast.error("Add a source or note for this historical payment.");
      return;
    }
    if (!historicalCommissionConfirmed) {
      toast.error("Confirm that the historical commission payment is accurate.");
      return;
    }
    recordHistoricalCommissionPaid.mutate({
      bookingId,
      grossAmount,
      vatAmount,
      paidAt: new Date(historicalCommissionPaidDate),
      sourceNote: historicalCommissionSourceNote.trim(),
    });
  };

  const handleGuardSaveAndMove = async () => {
    if (stageSaveInFlight.current || isSavingDetails || moveStage.isPending || !pendingStage) return;
    const needsPtsRef = pendingStage === 'Added to PTS' && !booking?.ptsRef && !editPts.trim();
    const needsPayDate = STAGES_REQUIRING_PAYMENT_DATE.includes(pendingStage ?? '') && !booking?.finalSupplierPaymentDate && !editPaymentDate;
    if (needsPtsRef) { toast.error("Please enter a PTS Reference."); return; }
    if (needsPayDate) { toast.error("Please enter a Final Supplier Payment Date."); return; }
    stageSaveInFlight.current = true;
    setIsSavingDetails(true);
    let detailsSaved = false;
    try {
      await updateDetails.mutateAsync({
        bookingId,
        ...(editPts.trim() && !booking?.ptsRef ? { ptsRef: editPts.trim() } : {}),
        ...(editPaymentDate && !booking?.finalSupplierPaymentDate ? { finalSupplierPaymentDate: new Date(editPaymentDate) } : {}),
      });
      detailsSaved = true;
      await utils.bookings.byId.invalidate({ id: bookingId });
      await moveStage.mutateAsync({ bookingId, toStage: pendingStage });
      setShowPaymentDateGuard(false);
      setPendingStage(null);
      toast.success("Details saved and booking moved.");
    } catch (err: any) {
      toast.error(err.message || (detailsSaved ? "Details saved, but the booking was not moved. Please try the status change again." : "Failed to save details"));
    } finally {
      stageSaveInFlight.current = false;
      setIsSavingDetails(false);
    }
  };

  const handleSendNote = async (isInternal: boolean) => {
    const content = isInternal ? internalNote : sharedNote;
    if (!content.trim()) return;
    const mentionUserIds = isInternal ? selectedMentionedAdmins.map((admin) => admin.id) : [];
    const shouldCreateActionTasks = isInternal && mentionUserIds.length > 0 && createMentionTasks;
    // Clear input immediately for instant feedback
    if (isInternal) setInternalNote(""); else setSharedNote("");
    if (isInternal) setIsSendingInternal(true); else setIsSendingShared(true);
    try {
      await addNote.mutateAsync({
        bookingId,
        content,
        isInternal,
        ...(isInternal ? { mentionUserIds, createActionTasks: shouldCreateActionTasks } : {}),
      });
      if (isInternal) setSelectedMentionedAdmins([]);
      // When admin replies via a shared note, auto-mark all unread agent messages as read
      if (!isInternal) { markNotesRead.mutate({ bookingId }); }
    } catch (err: any) {
      // Restore content on failure
      if (isInternal) setInternalNote(content); else setSharedNote(content);
      toast.error(err.message || "Failed to add note");
    } finally {
      if (isInternal) setIsSendingInternal(false); else setIsSendingShared(false);
    }
  };

  const handleSaveDetails = async () => {
    setIsSavingDetails(true);
    try {
      await updateDetails.mutateAsync({
        bookingId,
        ptsRef: editPts || undefined,
        topdogRef: editTopdog || undefined,
        crmRef: editCrmRef || undefined,
        destination: editDestination || undefined,
        finalSupplierPaymentDate: editPaymentDate ? new Date(editPaymentDate) : null,
        expectedCommission: editCommission ? Number(editCommission) : undefined,
        grossCost: editGrossCost ? Number(editGrossCost) : undefined,
        passengers: editPassengers ? parseInt(editPassengers) : undefined,
        numberOfNights: editNights ? parseInt(editNights) : undefined,
        clientName: editClientName.trim() || undefined,
        clientEmail: editClientEmail.trim() || null,
        departureDate: editDepartureDate ? new Date(editDepartureDate) : undefined,
        // Only send bookedDate if it was explicitly set by the admin — never overwrite with null
        ...(editBookedDate ? { bookedDate: new Date(editBookedDate) } : {}),
      });
      await utils.bookings.byId.invalidate({ id: bookingId });
      toast.success("Details saved");
    } catch (err: any) {
      toast.error(err.message || "Failed to save details");
    } finally {
      setIsSavingDetails(false);
    }
  };

  if (isLoading) return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="animate-spin" size={32} style={{ color: '#B6DDD8' }} />
    </div>
  );
  if (!booking) return <div className="text-center py-20 text-muted-foreground">Booking not found.</div>;

  const missingPaymentDate = !booking.finalSupplierPaymentDate && !editPaymentDate;
  const outstandingRefunds = (refundsList as any[]).filter(hasOutstandingRefundAction);
  const outstandingAmendments = (amendments as any[]).filter(hasOutstandingAmendmentAction);
  const outstandingReimbursements = (reimbItems as any[]).filter(hasOutstandingReimbursementAction);
  const outstandingMentionTasks = (bookingTasks as any[]).filter((task) => task.createdFrom === "booking_mention" && task.status !== "done");
  const activeCancellationRequests = (cancellationsList as any[]).filter((cancellation) => cancellation.status === "pending");
  const reimbursementDocumentCount = (reimbDocs as any[]).length + (reimbItems as any[]).reduce((total, item) => total + ((item.docs as any[] | undefined)?.length ?? 0), 0);
  const bookingDocumentCount = (bookingDocs as any[]).length;
  const reimbursementDocumentsMissing = booking.reimbursementsRequired
    && outstandingReimbursements.length > 0
    && reimbursementDocumentCount === 0;
  // Match the existing protected-review and payment-date warnings; no new financial rules.
  const orbitReviewRequired = isAdmin && !!orbitFinancialSync?.snapshot
    && orbitFinancialSync.events?.[0]?.outcome === "held_for_claim_review";
  const activityItems: BookingActivityItem[] = [
    ...(activeCancellationRequests.length > 0 ? [{ id: "booking-cancellations", label: `${activeCancellationRequests.length} cancellation request${activeCancellationRequests.length === 1 ? "" : "s"} awaiting action`, tone: "urgent" as const, icon: "cancellation" as const }] : []),
    ...(outstandingRefunds.length > 0 ? [{ id: "booking-refunds", label: `${outstandingRefunds.length} outstanding refund${outstandingRefunds.length === 1 ? "" : "s"}`, tone: "urgent" as const, icon: "refund" as const }] : []),
    ...(outstandingAmendments.length > 0 ? [{ id: "booking-amendments", label: `${outstandingAmendments.length} outstanding amendment${outstandingAmendments.length === 1 ? "" : "s"}`, tone: "warning" as const, icon: "amendment" as const }] : []),
    ...(outstandingReimbursements.length > 0 ? [{ id: "booking-reimbursements", label: `${outstandingReimbursements.length} reimbursement${outstandingReimbursements.length === 1 ? "" : "s"} to process`, tone: "warning" as const, icon: "reimbursement" as const }] : []),
    ...(outstandingMentionTasks.length > 0 ? [{ id: "booking-notes", label: `${outstandingMentionTasks.length} admin task${outstandingMentionTasks.length === 1 ? "" : "s"} outstanding`, tone: "warning" as const, icon: "task" as const }] : []),
    ...(reimbursementDocumentsMissing ? [{ id: "booking-reimbursements", label: "Reimbursement documents missing", tone: "urgent" as const, icon: "document" as const }] : []),
    ...(orbitReviewRequired ? [{ id: "booking-review", label: "Orbit financial update requires review", tone: "warning" as const, icon: "review" as const }] : []),
    ...(missingPaymentDate && STAGES_REQUIRING_PAYMENT_DATE.includes(booking.currentStage) ? [{ id: "booking-review", label: "Payment date missing", tone: "urgent" as const, icon: "review" as const }] : []),
    ...((bookingDocumentCount + reimbursementDocumentCount) > 0 ? [{ id: "booking-documents", label: `${bookingDocumentCount + reimbursementDocumentCount} document${bookingDocumentCount + reimbursementDocumentCount === 1 ? "" : "s"} uploaded`, tone: "success" as const, icon: "document" as const }] : []),
  ];
  const bookingOverviewItems: BookingOverviewItem[] = [
    {
      id: "booking-notes",
      label: "Notes & messages",
      detail: `${sharedNotes.length} shared · ${internalNotes.length} internal${outstandingMentionTasks.length > 0 ? ` · ${outstandingMentionTasks.length} task${outstandingMentionTasks.length === 1 ? "" : "s"} outstanding` : ""}${isAdmin && unreadStatusText ? ` · ${unreadStatusText}` : ""}`,
      tone: hasUnreadAgentMessages || outstandingMentionTasks.length > 0 ? "warning" : "info",
      icon: "notes",
    },
    ...(outstandingMentionTasks.length > 0 ? [{
      id: "booking-notes",
      label: "Admin tasks",
      detail: `${outstandingMentionTasks.filter((task) => task.status === "open").length} unacknowledged · ${outstandingMentionTasks.filter((task) => task.status === "in_progress").length} in progress`,
      tone: "warning" as const,
      icon: "task" as const,
    }] : []),
    ...(cancellationsList.length > 0 ? [{
      id: "booking-cancellations",
      label: "Cancellations",
      detail: activeCancellationRequests.length > 0 ? `${activeCancellationRequests.length} awaiting action` : `${cancellationsList.length} recorded`,
      tone: activeCancellationRequests.length > 0 ? "urgent" as const : "success" as const,
      icon: "cancellation" as const,
    }] : []),
    ...(amendments.length > 0 ? [{
      id: "booking-amendments",
      label: "Amendments",
      detail: outstandingAmendments.length > 0 ? `${outstandingAmendments.length} awaiting action` : `${amendments.length} recorded`,
      tone: outstandingAmendments.length > 0 ? "warning" as const : "success" as const,
      icon: "amendment" as const,
    }] : []),
    ...(refundsList.length > 0 ? [{
      id: "booking-refunds",
      label: "Refunds",
      detail: outstandingRefunds.length > 0 ? `${outstandingRefunds.length} awaiting action` : `${refundsList.length} recorded`,
      tone: outstandingRefunds.length > 0 ? "urgent" as const : "success" as const,
      icon: "refund" as const,
    }] : []),
    ...(outstandingReimbursements.length > 0 ? [{
      id: "booking-reimbursements",
      label: "Reimbursements",
      detail: `${outstandingReimbursements.length} to process`,
      tone: reimbursementDocumentsMissing ? "urgent" as const : "warning" as const,
      icon: "reimbursement" as const,
    }] : []),
    {
      id: "booking-documents",
      label: "Documents",
      detail: bookingDocumentCount + reimbursementDocumentCount > 0 ? `${bookingDocumentCount + reimbursementDocumentCount} uploaded` : "No documents uploaded",
      tone: reimbursementDocumentsMissing ? "urgent" : "info",
      icon: "document",
    },
    {
      id: "booking-history",
      label: "Booking history",
      detail: "Stages, actions and activity timeline",
      tone: "info",
      icon: "history",
    },
  ];

  return (
    <div className="portal-page portal-v2-page admin-booking-annotation-page min-w-0 mx-auto max-w-[96rem] space-y-3 break-words">
      {/* Header */}
      <div className="portal-page-header admin-booking-compact-header min-w-0 flex-wrap flex items-center gap-2 rounded-xl border bg-card p-3">
        <Link href={backHref}>
          <Button variant="ghost" size="sm" className="gap-2"><ArrowLeft size={16} />{backLabel}</Button>
        </Link>
        <div className="space-y-1 flex-1 min-w-0">
          <p className="portal-v2-eyebrow">Booking operations</p>
          <h1 className="text-xl font-bold">{booking.clientName}</h1>
          <p className="text-xs text-muted-foreground">Booking #{booking.id}{(booking as any).destination && <> · {(booking as any).destination}</>}{(booking as any).passengers != null && <> · {(booking as any).passengers} passengers (excl. infants)</>}{(booking as any).numberOfNights != null && <> · {(booking as any).numberOfNights} nights</>}</p>
          <div className="flex flex-wrap items-center gap-x-3">
            <dl aria-label="Booking references" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <BookingReference label="PTS" value={booking.ptsRef} />
              <BookingReference label="Orbit" value={(booking as any).crmRef} />
              {isAdmin && booking.topdogRef && <BookingReference label="Topdog" value={booking.topdogRef} />}
            </dl>
            {isAdmin && (
              <a href="#booking-edit-references" onClick={() => openBookingEditor("booking-edit-references")} className="inline-flex min-h-8 items-center gap-1.5 text-xs font-semibold text-[#28635d] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]">
                <Pencil size={12} />Edit references
              </a>
            )}
          </div>
        </div>
        <Badge variant="outline">{booking.currentStage}</Badge>
        <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t pt-2">
          <dl className="text-xs">              <div className="flex flex-wrap items-center gap-2">
                <dt className="text-muted-foreground">Agent</dt>
                <dd className="font-medium">
                  {(booking as any).agentName ?? `Agent #${booking.agentId}`}
                  {isAdmin && (
                    <BookingAgentReassignment
                      bookingId={bookingId}
                      currentAgentId={booking.agentId}
                      currentAgentName={(booking as any).agentName ?? `Agent #${booking.agentId}`}
                      isAdmin={isAdmin}
                    />
                  )}
                </dd>
              </div>
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <a href="#booking-edit-details" onClick={() => openBookingEditor()} className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-[#B6DDD8] bg-[#E4F3F0] px-3 text-xs font-semibold text-[#28635d] hover:bg-[#D5EBE6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]">
                <Pencil size={13} />Edit booking
              </a>
            )}
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => setCreateTaskOpen(true)}
          >
            <CheckSquare size={13} /> Create Task
          </Button>
            {isAdmin && <details className="relative rounded-md border bg-card text-sm">
              <summary className="cursor-pointer px-3 py-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]">More actions</summary>
              <div className="flex flex-wrap gap-2 border-t p-2">
          {isAdmin && (
            <>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs border-amber-300 text-amber-700 hover:bg-amber-50"
                onClick={() => setShowMergeDialog(true)}
              >
                <GitMerge size={13} /> Merge
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs border-red-300 text-red-600 hover:bg-red-50"
                onClick={() => setShowDeleteConfirm(true)}
              >
                <Trash2 size={13} /> Delete
              </Button>
            </>
          )}
              </div>
            </details>}
          </div>
        </div>
        {isAdmin && (
          <section id="booking-status" aria-label="Booking status controls" className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 border-t pt-2">
            <div className="min-w-0">
              <Label htmlFor="booking-stage-selector" className="text-sm font-semibold">Booking status</Label>
              <p className="text-xs text-muted-foreground">Move this booking to a pipeline column.</p>
            </div>
            <div className="w-full min-w-0 sm:w-80">
          <Select open={stageSelectorOpen} onOpenChange={setStageSelectorOpen} value={booking.currentStage} onValueChange={handleStageChange} disabled={isSavingDetails || moveStage.isPending}>
            <SelectTrigger id="booking-stage-selector" aria-label="Booking stage" className="w-full min-w-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STAGES.map((s) => {
                const isSystemManagedCommissionStage = [
                  "Commission Ready for Review",
                  "Commission Claimable",
                  "Commission Claimed",
                  "Commission Due for Payment",
                  "Commission Paid",
                ].includes(s);
                return (
                  <SelectItem key={s} value={s} disabled={isSystemManagedCommissionStage}>
                    {s}{isSystemManagedCommissionStage ? " — managed in Commission Due" : ""}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
            </div>
          </section>
        )}
      </div>
      <BookingActivityBar items={activityItems} />
      <section aria-label="Booking key dates and values" className="admin-booking-compact-summary grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        <article className="portal-panel border-[#B6DDD8] bg-[#EDF7F5] px-3 py-2">
          <h2 className="text-xs font-medium text-muted-foreground">Final supplier payment</h2>
          <p className="mt-1 text-sm font-semibold">{booking.finalSupplierPaymentDate ? format(new Date(booking.finalSupplierPaymentDate), "dd MMM yyyy") : "—"}</p>
        </article>
        <article className="portal-panel px-3 py-2">
          <h2 className="text-xs font-medium text-muted-foreground">Departure</h2>
          <p className="mt-1 text-sm font-semibold">{format(new Date(booking.departureDate), "dd MMM yyyy")}</p>
        </article>
        <article className="portal-panel px-3 py-2">
          <h2 className="text-xs font-medium text-muted-foreground">Booking value</h2>
          <p className="mt-1 text-sm font-semibold">{(booking as any).grossCost ? `£${Number((booking as any).grossCost).toFixed(2)}` : "—"}</p>
        </article>
        <article className="portal-panel border-[#B6DDD8] bg-[#EDF7F5] px-3 py-2">
          <h2 className="text-xs font-medium text-muted-foreground">Expected commission <span className="font-normal">(estimated)</span></h2>
          <p className="mt-1 text-sm font-semibold">{booking.expectedCommission ? `£${Number(booking.expectedCommission).toFixed(2)}` : "—"}</p>
        </article>
      </section>
      <nav aria-label="Booking section navigation" className="flex flex-wrap gap-1 rounded-xl border bg-card p-2 text-sm font-medium">
        <a href="#booking-details" className="rounded-lg bg-[#EDF7F5] px-3 py-2 text-[#25736F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]">Overview</a>
        <a href="#booking-notes" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 hover:bg-muted">
          Notes
          {isAdmin && unreadStatusText && <span aria-live="polite" aria-label={hasUnreadAgentMessages ? `${unreadAgentCount} unread agent message${unreadAgentCount === 1 ? "" : "s"}` : unreadStatusText} className={`rounded-full px-2 py-0.5 text-[11px] ${hasUnreadAgentMessages ? "bg-amber-100 font-semibold text-amber-900" : "bg-muted text-muted-foreground"}`}>{unreadStatusText}</span>}
        </a>
        <a href="#booking-documents" className="rounded-lg px-3 py-2 hover:bg-muted">Documents</a>
        <a href="#booking-requests" className="rounded-lg px-3 py-2 hover:bg-muted">Requests</a>
        <a href="#booking-history" className="rounded-lg px-3 py-2 hover:bg-muted">History</a>
      </nav>
      <div className="portal-v2-workspace admin-booking-reference-workspace grid grid-cols-1 min-[1100px]:grid-cols-[minmax(0,1.5fr)_minmax(21rem,1fr)] xl:grid-cols-[minmax(0,1.5fr)_minmax(21rem,1fr)] items-start gap-5">
        <main aria-label="Booking operational workspace" className="portal-v2-main min-w-0 space-y-4">
<Card id="booking-details" className="portal-panel scroll-mt-6"><CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3"><CardTitle className="text-base">Booking details</CardTitle><a href="#booking-edit-details" onClick={() => openBookingEditor()} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]"><Pencil size={12} /> Edit details</a></CardHeader><CardContent>            <dl className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Client</dt>
                <dd className="font-medium mt-0.5">{booking.clientName}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Client email</dt>
                <dd className="font-medium mt-0.5">{(booking as any).clientEmail ?? "—"}</dd>
              </div>
              {(booking as any).destination && (
                <div>
                  <dt className="text-muted-foreground">Destination</dt>
                  <dd className="font-medium mt-0.5">{(booking as any).destination}</dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">Departure</dt>
                <dd className="font-medium mt-0.5">{format(new Date(booking.departureDate), "dd MMM yyyy")}</dd>
              </div>
              {(booking as any).bookedDate && (
                <div>
                  <dt className="text-muted-foreground">Booked Date</dt>
                  <dd className="font-medium mt-0.5">{format(new Date((booking as any).bookedDate), "dd MMM yyyy")}</dd>
                </div>
              )}
              <div>
                <dt className="text-muted-foreground">Reimbursements</dt>
                <dd className="font-medium mt-0.5">{booking.reimbursementsRequired ? "Yes" : "No"}</dd>
              </div>
              {(booking as any).passengers != null && (
                <div>
                  <dt className="text-muted-foreground">Passengers (excl. infants)</dt>
                  <dd className="font-medium mt-0.5">{(booking as any).passengers}</dd>
                </div>
              )}
              {(booking as any).numberOfNights != null && (
                <div>
                  <dt className="text-muted-foreground">Number of Nights</dt>
                  <dd className="font-medium mt-0.5">{(booking as any).numberOfNights}</dd>
                </div>
              )}
            </dl>

</CardContent></Card>
          <details id="booking-edit-details" className="portal-panel scroll-mt-6"><summary className="cursor-pointer rounded-xl p-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B6DDD8]">Edit booking details</summary><div className="px-4 pb-4">            <div className="space-y-4">
              <section aria-label="Customer and travel fields" className="portal-v2-form-section space-y-3">
              <h3 className="text-sm font-semibold">Customer &amp; travel</h3>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1 col-span-1 sm:col-span-2">
                  <Label className="text-xs flex items-center gap-1"><User size={11} />Client Name</Label>
                  <Input value={editClientName} onChange={(e) => setEditClientName(e.target.value)} placeholder="Client full name" className="h-8 text-sm" />
                </div>
                <div className="space-y-1 col-span-1 sm:col-span-2">
                  <Label className="text-xs flex items-center gap-1"><svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>Client Email</Label>
                  <Input type="email" value={editClientEmail} onChange={(e) => setEditClientEmail(e.target.value)} placeholder="client@example.com" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs flex items-center gap-1"><Calendar size={11} />Departure Date</Label>
                  <Input type="date" value={editDepartureDate} onChange={(e) => setEditDepartureDate(e.target.value)} className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs flex items-center gap-1"><Calendar size={11} />Booked Date</Label>
                  <Input type="date" value={editBookedDate} onChange={(e) => setEditBookedDate(e.target.value)} className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Destination</Label>
                  <CountrySelect value={editDestination} onChange={setEditDestination} placeholder="Select country..." className="h-8 text-sm" />
                </div>
              </div>
              </section>
              <section id="booking-edit-references" aria-label="References and financial review fields" className="portal-v2-form-section scroll-mt-6 space-y-3">
              <h3 className="text-sm font-semibold">File &amp; financial review</h3>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="booking-edit-pts-ref" className="text-xs">PTS Ref</Label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input id="booking-edit-pts-ref" value={editPts} onChange={(e) => setEditPts(e.target.value)} placeholder="PTS..." className="h-8 text-sm" />
                    {booking.ptsRef && <CopyableRef value={booking.ptsRef} label="PTS ref" className="flex-shrink-0" />}
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="booking-edit-topdog-ref" className="text-xs">Topdog Ref</Label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input id="booking-edit-topdog-ref" value={editTopdog} onChange={(e) => setEditTopdog(e.target.value)} placeholder="TD..." className="h-8 text-sm" />
                    {booking.topdogRef && <CopyableRef value={booking.topdogRef} label="Topdog ref" className="flex-shrink-0" />}
                  </div>
                </div>
              </div>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="booking-edit-orbit-ref" className="text-xs flex items-center gap-1">Orbit Ref <span className="text-muted-foreground font-normal">(for commission sync)</span></Label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input id="booking-edit-orbit-ref" value={editCrmRef} onChange={(e) => setEditCrmRef(e.target.value)} placeholder="e.g. JLT-001" className="h-8 text-sm" />
                    {(booking as any).crmRef && <CopyableRef value={(booking as any).crmRef} label="Orbit ref" className="flex-shrink-0" />}
                  </div>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">PTS and Orbit references must be unique across bookings.</p>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs flex items-center gap-1">
                    <Calendar size={11} />
                    Final Supplier Payment Date
                    {missingPaymentDate && <span className="text-red-500 ml-1">*</span>}
                  </Label>
                  <Input
                    type="date"
                    value={editPaymentDate}
                    onChange={(e) => setEditPaymentDate(e.target.value)}
                    className={`h-8 text-sm ${missingPaymentDate ? "border-red-400 ring-1 ring-red-300" : ""}`}
                  />
                  {missingPaymentDate && (
                    <p className="text-xs text-red-500">Required before moving to "Added to PTS" or later</p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Expected Commission (£)</Label>
                  <Input type="number" value={editCommission} onChange={(e) => setEditCommission(e.target.value)} placeholder="0.00" className="h-8 text-sm" />
                </div>
              </div>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Passengers (excl. infants)</Label>
                  <Input type="number" min="1" step="1" value={editPassengers} onChange={(e) => setEditPassengers(e.target.value)} placeholder="e.g. 2" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Number of Nights</Label>
                  <Input type="number" min="0" step="1" value={editNights} onChange={(e) => setEditNights(e.target.value)} placeholder="e.g. 7" className="h-8 text-sm" />
                </div>
              </div>
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs flex items-center gap-1">
                    Gross booking price (£)
                    {(booking as any).grossCostLockedAt && (
                      <span className="text-[9px] font-normal text-amber-600 bg-amber-50 px-1 py-0.5 rounded border border-amber-200">
                        Agent-locked — admin override
                      </span>
                    )}
                  </Label>
                  <Input type="number" value={editGrossCost} onChange={(e) => setEditGrossCost(e.target.value)} placeholder="0.00" className="h-8 text-sm" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Margin</Label>
                  {(() => {
                    // Use Orbit-supplied margin directly — no portal-side recalculation
                    const orbitPct = (booking as any).orbitMarginPct != null ? Number((booking as any).orbitMarginPct) : null;
                    if (orbitPct === null) return <p className="text-xs text-muted-foreground h-8 flex items-center">—</p>;
                    return (
                      <div className={`h-8 flex items-center px-2 rounded text-sm font-semibold ${
                        orbitPct < 5 ? 'bg-red-100 text-red-700' : orbitPct < 10 ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'
                      }`}>
                        {orbitPct.toFixed(1)}%{orbitPct < 5 && ' ⚠ Low'}
                      </div>
                    );
                  })()}
                </div>
              </div>
              </section>
              <div className="flex flex-wrap items-center gap-2">
              <Button onClick={handleSaveDetails} disabled={isSavingDetails} size="sm"
                style={{ background: '#25736F', color: '#FFFFFF' }} className="gap-2">
                {isSavingDetails ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Details
              </Button>
                {isAdmin && <Button variant="outline" size="sm" onClick={openBookingStageSelector} disabled={isSavingDetails || moveStage.isPending} className="gap-1.5"><ArrowRight size={14} />Change status</Button>}
              </div>
            </div>
</div></details>

        {/* Notes */}
        <Card id="booking-notes" className="portal-panel scroll-mt-6">
          <CardHeader className="pb-3"><CardTitle className="text-base">Notes &amp; messages</CardTitle></CardHeader>
          <CardContent>
            {/* Unread message banner */}
            {hasUnreadAgentMessages && (
              <div className="min-w-0 flex-wrap flex items-center justify-between gap-3 mb-4 px-4 py-3 rounded-lg border"
                style={{ background: '#FFF6ED', borderColor: '#FFC3BC', color: '#92400e' }}>
                <div className="flex items-center gap-2">
                  <div className="flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold text-white"
                    style={{ background: '#f97316' }}>
                    {unreadAgentCount}
                  </div>
                  <span className="text-sm font-medium">
                    {unreadAgentCount === 1
                      ? '1 unread message from agent'
                      : `${unreadAgentCount} unread messages from agent`}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => markNotesRead.mutate({ bookingId })}
                  disabled={markNotesRead.isPending}
                  className="shrink-0 text-xs"
                  style={{ borderColor: '#FFC3BC', color: '#92400e', background: 'white' }}
                >
                  {markNotesRead.isPending
                    ? <Loader2 size={12} className="animate-spin mr-1" />
                    : <CheckCircle size={12} className="mr-1" />}
                  Mark as Read
                </Button>
              </div>
            )}
            <Tabs defaultValue="shared">
              <TabsList className="w-full mb-4">
                <TabsTrigger value="shared" className="flex-1">Shared ({sharedNotes.length})</TabsTrigger>
                <TabsTrigger value="internal" className="flex-1">
                  <Lock size={12} className="mr-1" />
                  Internal ({internalNotes.length})
                </TabsTrigger>
              </TabsList>

              <TabsContent value="shared" className="space-y-3">
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {sharedNotes.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">No shared notes yet</p>
                  ) : (sharedNotes as any[]).map((note) => {
                    const isSystem = note.content?.startsWith('[System]');
                    const isMe = note.authorId === user?.id;
                    const isAgent = note.authorRole === 'agent';

                    if (isSystem) {
                      return (
                        <div key={note.id} className="flex justify-center">
                          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs"
                            style={{ background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd' }}>
                            <span className="font-bold uppercase tracking-wide text-[10px]">System</span>
                            <span>{note.content.replace('[System] ', '')}</span>
                            <span className="opacity-50">{format(new Date(note.createdAt), 'dd MMM, HH:mm')}</span>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={note.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                        <div className="max-w-[85%] rounded-2xl px-3 py-2 text-sm"
                          style={{
                            background: isMe ? '#B6DDD8' : isAgent ? '#f0fdf4' : '#f3f4f6',
                            color: '#414141',
                            border: isAgent ? '1px solid #86efac' : 'none',
                          }}>
                          <p className="text-[10px] font-semibold mb-1 flex items-center gap-1.5" style={{ opacity: 0.75 }}>
                            {isAgent && !isMe && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide" style={{ background: '#16a34a', color: 'white' }}>Agent</span>
                            )}
                            {note.authorName}
                          </p>
                          <NoteContent content={note.content} />
                          <p className="text-xs opacity-50 mt-1">{format(new Date(note.createdAt), 'dd MMM, HH:mm')}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="min-w-0 flex-wrap flex gap-2 pt-2 border-t">
                  <Textarea value={sharedNote} onChange={(e) => setSharedNote(e.target.value)}
                    placeholder="Shared message (agent can see this)..." className="min-h-[56px] resize-none text-sm"
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSendNote(false); } }} />
                  <Button onClick={() => handleSendNote(false)} disabled={isSendingShared || !sharedNote.trim()}
                    style={{ background: '#25736F', color: '#FFFFFF' }} className="self-end">
                    {isSendingShared ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                  </Button>
                </div>
              </TabsContent>

              <TabsContent value="internal" className="space-y-3">
                <div className="p-2 rounded-lg text-xs flex items-center gap-2 mb-2"
                  style={{ background: '#FFF6ED', color: '#92400e' }}>
                  <Lock size={12} />
                  Internal notes are never visible to agents. Use <AtSign size={11} className="inline mx-0.5" /> to tag a colleague.
                </div>
                <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                  {internalNotes.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-4">No internal notes yet</p>
                  ) : (internalNotes as any[]).map((note) => {
                    const isSystem = note.content?.startsWith('[System]');
                    const isMe = note.authorId === user?.id;

                    if (isSystem) {
                      return (
                        <div key={note.id} className="flex justify-center">
                          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs"
                            style={{ background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd' }}>
                            <span className="font-bold uppercase tracking-wide text-[10px]">System</span>
                            <span>{note.content.replace('[System] ', '')}</span>
                            <span className="opacity-50">{format(new Date(note.createdAt), 'dd MMM, HH:mm')}</span>
                          </div>
                        </div>
                      );
                    }

                    const linkedMentionTasks = mentionTasksByNote.get(note.id) ?? [];
                    return (
                      <div key={note.id} className={`p-3 rounded-lg border text-sm ${isMe ? 'ml-4' : 'mr-4'}`}
                        style={{
                          background: isMe ? '#FFF6ED' : '#faf5ff',
                          borderColor: isMe ? '#FFC3BC' : '#d8b4fe',
                        }}>
                        <div className="flex items-center gap-1.5 mb-1">
                          <User size={11} className="opacity-50" />
                          <p className="text-[10px] font-semibold opacity-75">{note.authorName}</p>
                          {isMe && <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded" style={{ background: '#7c3aed', color: 'white' }}>You</span>}
                        </div>
                        <NoteContent content={note.content} />
                        {linkedMentionTasks.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {linkedMentionTasks.map((task) => {
                              const isDone = task.status === "done";
                              const isInProgress = task.status === "in_progress";
                              const statusLabel = isDone ? "Done" : isInProgress ? "Acknowledged" : "Awaiting acknowledgement";
                              const statusClass = isDone
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : isInProgress
                                ? "border-blue-200 bg-blue-50 text-blue-700"
                                : "border-amber-200 bg-amber-50 text-amber-800";
                              return (
                                <Link key={task.id} href="/admin/tasks" className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-semibold ${statusClass}`}>
                                  <CheckSquare size={10} />
                                  {task.assigneeName ?? "Admin"}: {statusLabel}
                                </Link>
                              );
                            })}
                          </div>
                        )}
                        <p className="text-xs opacity-50 mt-1">{format(new Date(note.createdAt), 'dd MMM, HH:mm')}</p>
                      </div>
                    );
                  })}
                </div>
                {/* @mention textarea with dropdown */}
                <div className="relative pt-2 border-t">
                  {selectedMentionedAdmins.length > 0 && (
                    <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-1 text-xs font-semibold text-amber-900">Tagged colleagues</span>
                        {selectedMentionedAdmins.map((admin) => (
                          <span key={admin.id} className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-white px-2 py-0.5 text-xs font-medium text-amber-900">
                            @{admin.name}
                            <button
                              type="button"
                              aria-label={`Remove ${admin.name} from action task recipients`}
                              onClick={() => setSelectedMentionedAdmins((current) => current.filter((selected) => selected.id !== admin.id))}
                              className="rounded-full text-amber-700 hover:text-amber-950"
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-amber-950">Create action tasks for tagged colleagues</p>
                          <p className="text-[11px] text-amber-800">Creates one booking-linked task per person. Turn off for an FYI-only tag.</p>
                        </div>
                        <Switch checked={createMentionTasks} onCheckedChange={setCreateMentionTasks} aria-label="Create action tasks for tagged colleagues" />
                      </div>
                    </div>
                  )}
                  <div className="min-w-0 flex-wrap flex gap-2">
                    <div className="flex-1 relative">
                      <Textarea
                        ref={internalTextareaRef}
                        value={internalNote}
                        onChange={handleInternalNoteChange}
                        placeholder="Internal note — type @ to mention a colleague..."
                        className="min-h-[56px] resize-none text-sm"
                        onKeyDown={(e) => {
                          if (e.key === "Escape") { setMentionDropdownOpen(false); return; }
                          if (e.key === "Enter" && !e.shiftKey && !mentionDropdownOpen) {
                            e.preventDefault();
                            handleSendNote(true);
                          }
                        }}
                        onBlur={() => setTimeout(() => setMentionDropdownOpen(false), 150)}
                      />
                      {/* @mention dropdown */}
                      {mentionDropdownOpen && filteredAdmins.length > 0 && (
                        <div className="absolute bottom-full left-0 mb-1 w-56 rounded-lg border shadow-lg z-50 overflow-hidden"
                          style={{ background: '#fff', borderColor: '#FFC3BC' }}>
                          {filteredAdmins.map((admin) => (
                            <button
                              key={admin.id}
                              type="button"
                              className="w-full text-left px-3 py-2 text-sm hover:bg-muted flex items-center gap-2"
                              onMouseDown={(e) => { e.preventDefault(); insertMention(admin); }}
                            >
                              <div className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
                                style={{ background: '#B6DDD8', color: '#414141' }}>
                                {admin.name.charAt(0).toUpperCase()}
                              </div>
                              <span>{admin.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <Button onClick={() => handleSendNote(true)} disabled={isSendingInternal || !internalNote.trim()}
                      style={{ background: '#FFC3BC', color: '#414141' }} className="self-end">
                      {isSendingInternal ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                    </Button>
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      {/* Linked Emails */}
      <LinkedEmailsCard bookingId={bookingId} />

      {/* Booking Documents */}
      <div id="booking-documents" className="scroll-mt-6">
        <AdminBookingDocumentsSection bookingId={bookingId} />
      </div>
      <section id="booking-requests" aria-label="Booking requests and PTS operations" className="scroll-mt-6 space-y-4">
      <div id="booking-cancellations">
        <CancellationRequestCard
          cancellations={cancellationsList as any[]}
          onAction={(cancellation) => {
            setCancellationActionTarget(cancellation);
            setMoveCancellationToCancelled(true);
          }}
        />
      </div>

      {/* Amendment Pipeline */}
      <div id="booking-amendments">
        <AmendmentPipelineCard
          amendments={amendments as any[]}
          adminUsers={adminUsers}
          onUpdatePipeline={(amendmentId, data) => updateAmendmentPipeline.mutate({ amendmentId, ...data })}
          isPending={updateAmendmentPipeline.isPending}
        />
      </div>

      {/* Refund Pipeline */}
      <div id="booking-refunds">
        <RefundPipelineCard
          refunds={refundsList as any[]}
          adminUsers={adminUsers}
          onUpdatePipeline={(refundId, data) => updateRefundPipeline.mutate({ refundId, ...data })}
          isPending={updateRefundPipeline.isPending}
        />
      </div>

<section aria-label="PTS and reimbursement operations" className="portal-v2-section"><Card className="portal-panel"><CardHeader><CardTitle className="text-base">PTS &amp; reimbursements</CardTitle></CardHeader><CardContent className="space-y-4">            {/* Suppliers & Docs Added to PTS toggle */}
            <div className="pt-3 border-t">
              <div
                className="flex items-center justify-between px-4 py-3 rounded-xl border-2 cursor-pointer transition-all select-none"
                style={{
                  background: (booking as any).suppliersAndDocsAddedToPts ? '#f0fdf4' : '#fafafa',
                  borderColor: (booking as any).suppliersAndDocsAddedToPts ? '#16a34a' : '#e2e8f0',
                }}
                onClick={() => toggleSuppliersAndDocs.mutate({ bookingId, value: !(booking as any).suppliersAndDocsAddedToPts })}
              >
                <div className="flex items-center gap-3">
                  <PackageCheck size={18} style={{ color: (booking as any).suppliersAndDocsAddedToPts ? '#16a34a' : '#94a3b8' }} />
                  <div>
                    <p className="text-sm font-semibold" style={{ color: (booking as any).suppliersAndDocsAddedToPts ? '#15803d' : '#374151' }}>
                      Suppliers &amp; Docs Added to PTS
                    </p>
                    <p className="text-xs" style={{ color: (booking as any).suppliersAndDocsAddedToPts ? '#16a34a' : '#94a3b8' }}>
                      {(booking as any).suppliersAndDocsAddedToPts ? 'Completed — all suppliers and documents submitted' : 'Not yet completed'}
                    </p>
                  </div>
                </div>
                <Switch
                  checked={!!(booking as any).suppliersAndDocsAddedToPts}
                  onCheckedChange={(val) => toggleSuppliersAndDocs.mutate({ bookingId, value: val })}
                  disabled={toggleSuppliersAndDocs.isPending}
                  onClick={(e) => e.stopPropagation()}
                  className="data-[state=checked]:bg-green-600"
                />
              </div>
            </div>

            {(reimbDocs as any[]).length > 0 && (
              <div className="pt-2 border-t space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Reimbursement Documents ({(reimbDocs as any[]).length})</p>
                {(reimbDocs as any[]).map((doc: any) => (
                  <div key={doc.id} className="flex items-center gap-2 text-sm">
                    <FileText size={13} style={{ color: '#25736F' }} className="flex-shrink-0" />
                    <a href={resolveDocUrl(doc.fileUrl, doc.fileKey) ?? '#'} target="_blank" rel="noopener noreferrer"
                      className="underline truncate flex-1" style={{ color: '#25736F' }}>
                      {doc.fileName || 'View document'}
                    </a>
                    <span className="text-xs text-muted-foreground flex-shrink-0">
                      {doc.uploadedAt ? new Date(doc.uploadedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''}
                    </span>
                    <button
                      type="button"
                      className="text-red-400 hover:text-red-600 flex-shrink-0 ml-1"
                      title="Delete document"
                      onClick={() => {
                        if (confirm(`Delete "${doc.fileName || 'this document'}"? This cannot be undone.`)) {
                          deleteReimbDocMutation.mutate({ docId: doc.id });
                        }
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {booking.reimbursementsRequired && (reimbDocs as any[]).length === 0 && (reimbItems as any[]).every((item: any) => (item.docs ?? []).length === 0) && (
              <div className="pt-2 border-t">
                <p className="text-xs text-amber-600 flex items-center gap-1">
                  <FileText size={12} /> No documents uploaded yet
                </p>
              </div>
            )}

            {/* Reimbursement Audit Trail */}
            {(reimbAuditLog as any[]).length > 0 && (
              <div className="pt-2 border-t space-y-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                  <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                  Reimbursement Activity
                </p>
                <div className="space-y-1">
                  {(reimbAuditLog as any[]).map((entry: any) => {
                    const isBackfill = entry.note?.includes('Backfilled');
                    return (
                      <div key={entry.id} className="flex items-start gap-2 text-xs py-1.5 border-b last:border-0">
                        <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center flex-shrink-0 mt-0.5">
                          <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                        </div>
                        <div className="flex-1 min-w-0">
                          {(() => {
                            const item = (reimbItems as any[]).find((reimbursement) => reimbursement.id === entry.reimbursementItemId);
                            return item ? <span className="mr-1 text-muted-foreground">{item.supplierName} —</span> : null;
                          })()}
                          <span className="font-medium">{entry.actedByName ?? 'Admin'}</span>
                          {entry.action === 'status_changed' && (
                            <span className="text-muted-foreground">
                              {' '}changed status from{' '}
                              <span className="font-medium capitalize">{entry.oldStatus ?? '—'}</span>
                              {' '}to{' '}
                              <span className="font-medium capitalize" style={{ color: entry.newStatus === 'paid' ? '#065f46' : entry.newStatus === 'scheduled' ? '#1d4ed8' : '#92400e' }}>{entry.newStatus}</span>
                            </span>
                          )}
                          {entry.action === 'agent_chased' && (
                            <span className="text-muted-foreground"> set this reimbursement to <span className="font-medium text-orange-800">Awaiting agent</span></span>
                          )}
                          {entry.action === 'agent_response_checked' && (
                            <span className="text-muted-foreground"> confirmed the requested information was checked and returned it to <span className="font-medium text-amber-800">Pending</span></span>
                          )}
                          {entry.action === 'document_reassigned_out' && (
                            <span className="text-muted-foreground"> moved a document out of this reimbursement</span>
                          )}
                          {entry.action === 'document_reassigned_in' && (
                            <span className="text-muted-foreground"> moved a document into this reimbursement</span>
                          )}
                          {entry.note && !isBackfill && (
                            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground">{entry.note}</p>
                          )}
                          {isBackfill && <span className="text-muted-foreground italic"> (historical record)</span>}
                        </div>
                        <span className="text-muted-foreground flex-shrink-0 whitespace-nowrap">
                          {new Date(entry.actedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Reimbursement Items Panel */}
            {(reimbItems as any[]).length > 0 && (
              <div id="booking-reimbursements" className="scroll-mt-6 space-y-3 border-t pt-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Reimbursement Items ({(reimbItems as any[]).length})</p>
                {(reimbItems as any[]).map((item: any) => {
                  const statusColor = item.status === 'paid' ? '#065f46' : item.status === 'scheduled' ? '#1d4ed8' : item.status === 'awaiting_agent' ? '#9a3412' : '#92400e';
                  const statusBg = item.status === 'paid' ? '#d1fae5' : item.status === 'scheduled' ? '#dbeafe' : item.status === 'awaiting_agent' ? '#ffedd5' : '#fef3c7';
                  const statusLabel = item.status === 'paid' ? 'Paid' : item.status === 'scheduled' ? 'Scheduled' : item.status === 'awaiting_agent' ? 'Awaiting agent' : 'Pending';
                  const docs: any[] = item.docs ?? [];
                  return (
                    <div key={item.id} className="rounded-lg border overflow-hidden" style={{ background: item.isLate ? '#fffbeb' : '#fafafa', borderColor: item.isLate ? '#f59e0b' : undefined }}>
                      {/* Item header */}
                      <div className="flex items-center gap-2 px-3 py-2 portal-action-row max-sm:flex-col max-sm:items-stretch">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold truncate">{item.supplierName}</p>
                          <p className="text-xs text-muted-foreground">£{Number(item.amount).toFixed(2)}{item.isLate ? ' · 🕒 Late submission' : ''}</p>
                          {item.jltCompanyCard && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 mt-0.5">
                              💳 JLT Company Card — retain funds
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: statusBg, color: statusColor }}>
                          {statusLabel}
                        </span>
                        {item.status === 'pending' && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-6 px-2 flex-shrink-0"
                            disabled={updateReimbStatus.isPending}
                            onClick={() => updateReimbStatus.mutate({ id: item.id, status: 'scheduled' })}
                          >
                            Mark Scheduled
                          </Button>
                        )}
                        {item.status === 'awaiting_agent' && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-6 px-2 flex-shrink-0"
                            disabled={updateReimbStatus.isPending}
                            onClick={() => updateReimbStatus.mutate({ id: item.id, status: 'scheduled' })}
                          >
                            Mark Scheduled
                          </Button>
                        )}
                        {item.status === 'scheduled' && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-xs h-6 px-2 flex-shrink-0"
                            disabled={updateReimbStatus.isPending}
                            onClick={() => updateReimbStatus.mutate({ id: item.id, status: 'paid' })}
                          >
                            Mark Paid
                          </Button>
                        )}
                        <button
                          onClick={() => {
                            if (!window.confirm(`Delete "${item.supplierName}"? This cannot be undone.`)) return;
                            deleteReimbItem.mutate({ id: item.id });
                          }}
                          disabled={deleteReimbItem.isPending}
                          title="Delete this reimbursement item"
                          className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium hover:bg-red-50 text-red-500 border border-red-200"
                        >
                          <Trash2 size={10} /> Delete
                        </button>
                      </div>
                      {/* Documents for this item */}
                      <div className="border-t px-3 py-2 space-y-1" style={{ background: '#f8fafc' }}>
                        <p className="text-xs font-medium text-muted-foreground mb-1">
                          Documents ({docs.length})
                        </p>
                        {docs.length === 0 ? (
                          <p className="text-xs text-muted-foreground italic">No documents uploaded yet for this reimbursement.</p>
                        ) : (
                          docs.map((doc: any) => (
                            <div key={doc.id} className="flex items-center gap-2 text-xs">
                              <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#065f46" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                              <a href={resolveDocUrl(doc.fileUrl, doc.fileKey) ?? '#'} target="_blank" rel="noopener noreferrer" className="underline truncate flex-1" style={{ color: '#065f46' }}>{doc.fileName}</a>
                              <span className="text-muted-foreground flex-shrink-0">{doc.createdAt ? new Date(doc.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : ''}</span>
                              {isAdmin && (reimbItems as any[]).length > 1 && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 shrink-0 border-sky-200 px-2 text-[10px] text-sky-800 hover:bg-sky-50"
                                  onClick={() => setReimbursementDocumentMove({ document: doc, fromItem: item, targetItemId: '' })}
                                >
                                  Move
                                </Button>
                              )}
                            </div>
                          ))
                        )}
                        {item.status === 'awaiting_agent' && item.nextFollowUpAt && (
                          <p className={`pt-1 text-xs font-medium ${new Date(item.nextFollowUpAt).getTime() < new Date().setHours(0, 0, 0, 0) ? 'text-red-700' : 'text-orange-800'}`}>
                            Next follow-up: {format(new Date(item.nextFollowUpAt), 'dd MMM yyyy')}
                          </p>
                        )}
                        {item.status !== 'paid' && (
                          <div className="flex flex-wrap gap-2 pt-2">
                            {item.status !== 'awaiting_agent' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 border-orange-300 text-xs text-orange-800 hover:bg-orange-50"
                                onClick={() => setAwaitingReimbursementTarget(item)}
                              >
                                Awaiting agent
                              </Button>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 border-orange-300 text-xs text-orange-800 hover:bg-orange-50"
                                  onClick={() => setAwaitingReimbursementTarget(item)}
                                >
                                  Chase again
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

</CardContent></Card></section>
      </section>
        </main>
<aside aria-label="Booking controls and financial context" className="portal-v2-rail min-w-0 space-y-4">
      <BookingWorkspaceOverview currentStage={booking.currentStage} items={bookingOverviewItems} />
<section id="booking-review" aria-label="Stage and administrative actions" className="portal-v2-section scroll-mt-6 rounded-xl border bg-card p-4 space-y-3">
<h2 className="text-base font-semibold">Commission review &amp; booking status</h2><p className="text-xs text-muted-foreground">Current booking stage. Commission stages are managed in Commission Due.</p>        <div className="min-w-0 flex flex-wrap items-center gap-2 portal-action-row">
          {booking.isPersonalBooking && (
            <Badge className="gap-1 text-xs bg-teal-100 text-teal-800 border border-teal-300 hover:bg-teal-100">
              Personal Booking
            </Badge>
          )}
          {missingPaymentDate && STAGES_REQUIRING_PAYMENT_DATE.includes(booking.currentStage) && (
            <Badge variant="destructive" className="gap-1 text-xs">
              <AlertTriangle size={10} /> Payment date missing
            </Badge>
          )}
          {isAdmin && booking.currentStage === "Commission Due for Payment" && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs border-amber-300 text-amber-800 hover:bg-amber-50"
              onClick={() => setShowCommissionRecoveryConfirm(true)}
            >
              <RefreshCw size={13} /> Restore Commission Review
            </Button>
          )}
          {isAdmin && booking.currentStage !== "Commission Paid" && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs border-emerald-300 text-emerald-800 hover:bg-emerald-50"
              onClick={openHistoricalCommissionPaid}
            >
              <CheckCircle2 size={13} /> Record Historic Commission Paid
            </Button>
          )}

        </div>

              {isAdmin && orbitFinancialSync?.snapshot && (() => {
                const latestEvent = orbitFinancialSync.events?.[0] ?? null;
                const isHeld = latestEvent?.outcome === "held_for_claim_review";
                const snapshot = orbitFinancialSync.snapshot;
                if (!isHeld) {
                  return (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      Last synced from Orbit: {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")}
                    </p>
                  );
                }
                return (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="h-4 w-4" />
                          Orbit financial update requires review
                        </p>
                        <p className="mt-1 text-xs opacity-85">
                          Snapshot received {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")}
                          {latestEvent?.receivedAt ? ` · portal recorded ${format(new Date(latestEvent.receivedAt), "dd MMM yyyy, HH:mm")}` : ""}
                        </p>
                      </div>
                      <Badge variant="outline" className="border-amber-400 bg-white/70 text-amber-900">
                        Review required
                      </Badge>
                    </div>
                    <div className="mt-2 grid gap-1 text-xs sm:grid-cols-3">
                      <span>Gross: {snapshot.grossBookingValue === null ? "—" : `£${Number(snapshot.grossBookingValue).toFixed(2)}`}</span>
                      <span>Margin: {snapshot.marginPct === null ? "Unavailable" : `${Number(snapshot.marginPct).toFixed(1)}%`}</span>
                      <span>Expected commission: {snapshot.expectedCommission === null ? "Unavailable" : `£${Number(snapshot.expectedCommission).toFixed(2)}`}</span>
                    </div>
                    <p className="mt-2 text-xs font-medium">
                      {latestEvent?.reason ?? "This revision is retained for comparison and has not changed the booking because its financial workflow is protected."}
                    </p>
                  </div>
                );
              })()}
</section>
      {/* Full History Overview */}
      {/* expandedHistoryItems tracks which timeline event IDs are expanded */}
      <Card id="booking-history" className="portal-panel scroll-mt-6">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <History size={16} style={{ color: '#25736F' }} />
            Recent activity
          </CardTitle>
          <p className="text-xs text-muted-foreground">Full Booking History · newest first</p>
        </CardHeader>
        <CardContent className="max-h-80 overflow-y-auto overscroll-contain">
          {(() => {
            // Build a unified timeline from all history sources
            type TimelineEvent = {
              id: string;
              type: 'stage' | 'amendment' | 'refund' | 'cancellation' | 'reimbursement';
              timestamp: Date;
              title: string;
              description?: string;
              status?: string;
              statusColor?: string;
              statusBg?: string;
            };

            const events: TimelineEvent[] = [];

            // Stage changes
            (stageHistory as any[]).forEach((h) => {
              events.push({
                id: `stage-${h.id}`,
                type: 'stage',
                timestamp: new Date(h.movedAt),
                title: h.fromStage ? `Stage: ${h.fromStage} → ${h.toStage}` : `Stage set to: ${h.toStage}`,
                description: h.movedByName ? `By ${h.movedByName}` : undefined,
              });
            });

            // Amendments
            (amendments as any[]).forEach((a) => {
              const statusColor = a.status === 'actioned' ? '#065f46' : '#92400e';
              const statusBg = a.status === 'actioned' ? '#d1fae5' : '#fef3c7';
              events.push({
                id: `amendment-${a.id}`,
                type: 'amendment',
                timestamp: new Date(a.createdAt),
                title: 'Amendment Request',
                description: a.details ?? undefined,
                status: a.status === 'actioned' ? 'Actioned' : 'Pending',
                statusColor,
                statusBg,
              });
            });

            // Refunds
            (refundsList as any[]).forEach((r) => {
              const statusColor = r.pipelineStage === 'Actioned' ? '#065f46' : '#1d4ed8';
              const statusBg = r.pipelineStage === 'Actioned' ? '#d1fae5' : '#dbeafe';
              events.push({
                id: `refund-${r.id}`,
                type: 'refund',
                timestamp: new Date(r.createdAt),
                title: `Refund Request (${r.refundType})`,
                description: r.refundReason ?? undefined,
                status: r.pipelineStage ?? 'To Do',
                statusColor,
                statusBg,
              });
            });

            // Cancellations
            (cancellationsList as any[]).forEach((c) => {
              events.push({
                id: `cancellation-${c.id}`,
                type: 'cancellation',
                timestamp: new Date(c.confirmedAt),
                title: 'Cancellation Request',
                description: c.status === 'actioned' ? 'Actioned by admin' : 'Pending admin action',
                status: c.status === 'actioned' ? 'Actioned' : 'Pending',
                statusColor: c.status === 'actioned' ? '#065f46' : '#dc2626',
                statusBg: c.status === 'actioned' ? '#d1fae5' : '#fee2e2',
              });
            });

            // Reimbursements
            (reimbItems as any[]).forEach((ri) => {
              const statusColor = ri.status === 'paid' ? '#065f46' : ri.status === 'scheduled' ? '#1d4ed8' : '#92400e';
              const statusBg = ri.status === 'paid' ? '#d1fae5' : ri.status === 'scheduled' ? '#dbeafe' : '#fef3c7';
              events.push({
                id: `reimb-${ri.id}`,
                type: 'reimbursement',
                timestamp: new Date(ri.createdAt),
                title: `Reimbursement: ${ri.supplierName}`,
                description: `£${Number(ri.amount).toFixed(2)}${ri.isLate ? ' · Late submission' : ''}`,
                status: ri.status === 'paid' ? 'Paid' : ri.status === 'scheduled' ? 'Scheduled' : 'Pending',
                statusColor,
                statusBg,
              });
            });

            // Sort by timestamp descending (newest first)
            events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

            if (events.length === 0) {
              return (
                <p className="text-sm text-muted-foreground text-center py-6">
                  No history recorded yet for this booking.
                </p>
              );
            }

            const typeConfig: Record<string, { icon: React.ReactNode; color: string; bg: string }> = {
              stage: { icon: <RefreshCw size={13} />, color: '#0369a1', bg: '#e0f2fe' },
              amendment: { icon: <Edit3 size={13} />, color: '#7c3aed', bg: '#f3e8ff' },
              refund: { icon: <DollarSign size={13} />, color: '#0891b2', bg: '#cffafe' },
              cancellation: { icon: <XCircle size={13} />, color: '#dc2626', bg: '#fee2e2' },
              reimbursement: { icon: <Clock size={13} />, color: '#d97706', bg: '#fef3c7' },
            };

            return (
              <div className="relative">
                {/* Vertical line */}
                <div className="absolute left-4 top-0 bottom-0 w-0.5" style={{ background: '#e5e7eb' }} />
                <div className="space-y-0">
                  {events.map((event, idx) => {
                    const cfg = typeConfig[event.type];
                    return (
                      <div key={event.id} className="relative flex gap-3 pb-4">
                        {/* Icon bubble */}
                        <div
                          className="relative z-10 flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center"
                          style={{ background: cfg.bg, color: cfg.color, border: `1.5px solid ${cfg.color}20` }}
                        >
                          {cfg.icon}
                        </div>
                        {/* Content */}
                        <div className="flex-1 min-w-0 pt-0.5">
                          <div className="flex items-start gap-2 flex-wrap">
                            <p className="text-sm font-medium flex-1 min-w-0">{event.title}</p>
                            {event.status && (
                              <span
                                className="text-xs font-semibold px-2 py-0.5 rounded-full flex-shrink-0"
                                style={{ background: event.statusBg, color: event.statusColor }}
                              >
                                {event.status}
                              </span>
                            )}
                          </div>
                          {event.description && (() => {
                              const LIMIT = 200;
                              const isLong = event.description.length > LIMIT;
                              const expandKey = event.id;
                              const isExpanded = expandedHistoryItems.has(expandKey);
                              return (
                                <div className="mt-0.5">
                                  <p className="text-xs text-muted-foreground leading-relaxed">
                                    {isLong && !isExpanded ? event.description.slice(0, LIMIT) + '…' : event.description}
                                  </p>
                                  {isLong && (
                                    <button
                                      onClick={() => setExpandedHistoryItems((prev: Set<string>) => {
                                        const next = new Set(prev);
                                        if (isExpanded) next.delete(expandKey); else next.add(expandKey);
                                        return next;
                                      })}
                                      className="text-[10px] font-medium mt-0.5 hover:underline"
                                      style={{ color: '#25736F' }}
                                    >
                                      {isExpanded ? 'Show less' : 'Show more'}
                                    </button>
                                  )}
                                </div>
                              );
                            })()}
                          <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                            <Clock size={10} className="opacity-60" />
                            {format(event.timestamp, 'dd MMM yyyy, HH:mm')}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </CardContent>
      </Card>


      {/* Reduced Margin Approval */}
      <ReducedMarginCard bookingId={bookingId} booking={booking as any} />

      {/* Friends & Family Voucher */}
      <FnfVoucherAdminCard bookingId={bookingId} booking={booking as any} />

      {/* Payment Links */}
      <PaymentsCard bookingId={bookingId} booking={booking} />

</aside>
      </div>

      <Dialog open={!!reimbursementDocumentMove} onOpenChange={(open) => { if (!open) setReimbursementDocumentMove(null); }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sky-900">
              <FolderOpen className="h-5 w-5" /> Move reimbursement document
            </DialogTitle>
            <DialogDescription className="space-y-2 pt-1 text-sm leading-relaxed">
              <span className="block">Use this only to correct a document saved against the wrong reimbursement on this booking.</span>
              <span className="block">The file will not be deleted or replaced. Its original and new reimbursement will both receive an activity record.</span>
            </DialogDescription>
          </DialogHeader>
          {reimbursementDocumentMove && (
            <div className="space-y-4 py-2">
              <div className="rounded-lg border border-sky-100 bg-sky-50 p-3 text-sm text-sky-950">
                <p className="font-semibold break-words">{reimbursementDocumentMove.document.fileName}</p>
                <p className="mt-1 text-xs text-sky-900/75">Currently attached to: {reimbursementDocumentMove.fromItem.supplierName} (£{Number(reimbursementDocumentMove.fromItem.amount).toFixed(2)})</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="reimbursement-document-target">Move to reimbursement</Label>
                <Select
                  value={reimbursementDocumentMove.targetItemId || undefined}
                  onValueChange={(targetItemId) => setReimbursementDocumentMove((current) => current ? { ...current, targetItemId } : current)}
                >
                  <SelectTrigger id="reimbursement-document-target">
                    <SelectValue placeholder="Select the correct reimbursement" />
                  </SelectTrigger>
                  <SelectContent>
                    {(reimbItems as any[])
                      .filter((item: any) => item.id !== reimbursementDocumentMove.fromItem.id)
                      .map((item: any) => (
                        <SelectItem key={item.id} value={String(item.id)}>
                          {item.supplierName} · £{Number(item.amount).toFixed(2)} · {item.status.replace(/_/g, " ")}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" onClick={() => setReimbursementDocumentMove(null)} disabled={moveReimbursementDocument.isPending}>Cancel</Button>
            <Button
              className="bg-sky-700 text-white hover:bg-sky-800"
              disabled={moveReimbursementDocument.isPending || !reimbursementDocumentMove?.targetItemId}
              onClick={() => {
                if (!reimbursementDocumentMove?.targetItemId) return;
                moveReimbursementDocument.mutate({
                  documentId: reimbursementDocumentMove.document.id,
                  bookingId,
                  fromReimbursementItemId: reimbursementDocumentMove.fromItem.id,
                  toReimbursementItemId: Number(reimbursementDocumentMove.targetItemId),
                });
              }}
            >
              {moveReimbursementDocument.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FolderOpen className="mr-1.5 h-4 w-4" />}
              Move &amp; record correction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!cancellationActionTarget} onOpenChange={(open) => { if (!open) setCancellationActionTarget(null); }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><XCircle className="h-5 w-5 text-red-600" /> Action cancellation request</DialogTitle>
            <DialogDescription>Confirm that the cancellation request has been processed. You can also move the booking into the Cancelled pipeline stage.</DialogDescription>
          </DialogHeader>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-red-100 bg-red-50 p-3">
            <input
              type="checkbox"
              checked={moveCancellationToCancelled}
              onChange={(event) => setMoveCancellationToCancelled(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-gray-300"
            />
            <span className="text-sm text-foreground">
              Move booking to <strong>Cancelled</strong> stage
              <span className="mt-0.5 block text-xs text-muted-foreground">The agent will receive an email and in-portal notification.</span>
            </span>
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancellationActionTarget(null)} disabled={markCancellationActioned.isPending}>Cancel</Button>
            <Button variant="destructive" onClick={() => cancellationActionTarget && markCancellationActioned.mutate({ cancellationId: cancellationActionTarget.id, moveToCancelled: moveCancellationToCancelled })} disabled={markCancellationActioned.isPending}>
              {markCancellationActioned.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-4 w-4" />}
              Confirm & action
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Query Message Dialog */}
      <Dialog open={showQueryDialog} onOpenChange={(open) => { if (!open) { setShowQueryDialog(false); setPendingStage(null); setQueryMessage(""); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-7 h-7 rounded-full text-sm" style={{ background: '#fefce8', color: '#854d0e' }}>?</span>
              Send Query to Agent
            </DialogTitle>
            <DialogDescription>
              This message will be posted as a shared note visible to the agent and will also trigger a query notification email. You can edit the message below before sending.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label className="text-sm font-medium">Message to Agent</Label>
            <Textarea
              value={queryMessage}
              onChange={(e) => setQueryMessage(e.target.value)}
              className="min-h-[140px] text-sm resize-none"
              placeholder="Describe the query for the agent..."
              autoFocus
            />
            <p className="text-xs text-muted-foreground">This will also move the booking to the <strong>Query</strong> stage.</p>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setShowQueryDialog(false); setPendingStage(null); setQueryMessage(""); }}>
              Cancel
            </Button>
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

      {/* Stage Move Guard Dialog — requires PTS ref (Added to PTS) and/or payment date */}
      <Dialog open={showPaymentDateGuard} onOpenChange={(open) => {
        if (isSavingDetails) return;
        setShowPaymentDateGuard(open);
        if (!open) setPendingStage(null);
      }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-amber-500" />
              Required Details to Move to "{pendingStage}"
            </DialogTitle>
            <DialogDescription>
              Please complete the fields below before moving this booking to <strong>"{pendingStage}"</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {/* PTS Reference — only shown when moving to Added to PTS and no ref yet */}
            {pendingStage === 'Added to PTS' && !booking?.ptsRef && (
              <div className="space-y-1.5">
                <Label className="text-sm font-semibold">
                  PTS Reference <span className="text-destructive">*</span>
                </Label>
                <Input
                  type="text"
                  placeholder="e.g. 2T0096300"
                  value={editPts}
                  onChange={(e) => setEditPts(e.target.value)}
                  className="h-9"
                  autoFocus
                />
                <p className="text-xs text-muted-foreground">Sent to the agent for bank transfers and PPS payment links.</p>
              </div>
            )}
            {/* Payment Date — shown when required and not yet set */}
            {STAGES_REQUIRING_PAYMENT_DATE.includes(pendingStage ?? '') && !booking?.finalSupplierPaymentDate && (
              <div className="space-y-1.5">
                <Label className="text-sm font-semibold">
                  Final Supplier Payment Date <span className="text-destructive">*</span>
                </Label>
                <Input
                  type="date"
                  value={editPaymentDate}
                  onChange={(e) => setEditPaymentDate(e.target.value)}
                  className="h-9"
                />
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={isSavingDetails} onClick={() => { setShowPaymentDateGuard(false); setPendingStage(null); }}>
              Cancel
            </Button>
            <Button
              onClick={handleGuardSaveAndMove}
              disabled={
                isSavingDetails || moveStage.isPending ||
                (pendingStage === 'Added to PTS' && !booking?.ptsRef && !editPts.trim()) ||
                (STAGES_REQUIRING_PAYMENT_DATE.includes(pendingStage ?? '') && !booking?.finalSupplierPaymentDate && !editPaymentDate)
              }
              style={{ background: '#25736F', color: '#FFFFFF' }}
            >
              {isSavingDetails ? <Loader2 size={14} className="animate-spin mr-2" /> : null}
              Save &amp; Move
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCommissionRecoveryConfirm} onOpenChange={setShowCommissionRecoveryConfirm}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-800">
              <RefreshCw size={18} /> Restore Commission Review
            </DialogTitle>
            <DialogDescription className="space-y-3 pt-2 text-sm leading-relaxed">
              <span className="block">Use this only when a booking was previously moved to <strong>Commission Due for Payment</strong> without a commission claim being created.</span>
              <span className="block">The booking will return to <strong>Commission Ready for Review</strong>. No commission claim will be created, no payment will be recorded, and the agent will not be notified.</span>
              <span className="block">From Commission Due, complete the normal review and select <strong>Confirm & Auto-Claim</strong> for a pre-authorised booking, or <strong>Confirm & Mark Claimable</strong> for a standard booking.</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowCommissionRecoveryConfirm(false)}>Cancel</Button>
            <Button
              className="bg-amber-600 text-white hover:bg-amber-700"
              disabled={restoreCommissionReview.isPending}
              onClick={() => restoreCommissionReview.mutate({ bookingId })}
            >
              {restoreCommissionReview.isPending ? "Restoring…" : "Restore to Review"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showHistoricalCommissionPaid} onOpenChange={setShowHistoricalCommissionPaid}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 size={18} /> Record Historic Commission Paid
            </DialogTitle>
            <DialogDescription className="space-y-2 pt-2 text-sm leading-relaxed">
              <span className="block">Use this only for a commission already paid outside the Portal. If the file only has an old pending or top-up marker with no payment history, it will be safely reconciled into this historic paid record.</span>
              <span className="block">It creates or reconciles one paid commission record, moves the booking to <strong>Commission Paid</strong>, and leaves a private audit note. It does not email the agent or create a payment run.</span>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid-cols-1 portal-form-grid grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="historic-commission-amount">Commission paid (£)</Label>
                <Input
                  id="historic-commission-amount"
                  type="number"
                  min="0"
                  step="0.01"
                  value={historicalCommissionAmount}
                  onChange={(event) => setHistoricalCommissionAmount(event.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="historic-commission-vat">VAT (£, optional)</Label>
                <Input
                  id="historic-commission-vat"
                  type="number"
                  min="0"
                  step="0.01"
                  value={historicalCommissionVat}
                  onChange={(event) => setHistoricalCommissionVat(event.target.value)}
                  placeholder="Leave blank if unknown"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="historic-commission-date">Date paid</Label>
              <Input
                id="historic-commission-date"
                type="date"
                max={format(new Date(), "yyyy-MM-dd")}
                value={historicalCommissionPaidDate}
                onChange={(event) => setHistoricalCommissionPaidDate(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="historic-commission-source">Source / note</Label>
              <Textarea
                id="historic-commission-source"
                value={historicalCommissionSourceNote}
                onChange={(event) => setHistoricalCommissionSourceNote(event.target.value)}
                placeholder="For example: Paid in a pre-Portal PTS remittance on 14 September 2025."
                rows={3}
              />
              <p className="text-xs text-muted-foreground">This private note is retained on the booking as the audit trail.</p>
            </div>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <input
                type="checkbox"
                checked={historicalCommissionConfirmed}
                onChange={(event) => setHistoricalCommissionConfirmed(event.target.checked)}
                className="mt-0.5 h-4 w-4 accent-emerald-600"
              />
              <span>I confirm this commission was already paid outside the Portal and the date and amount above are accurate.</span>
            </label>
          </div>
          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowHistoricalCommissionPaid(false)}>Cancel</Button>
            <Button
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              disabled={recordHistoricalCommissionPaid.isPending || !historicalCommissionConfirmed}
              onClick={submitHistoricalCommissionPaid}
            >
              {recordHistoricalCommissionPaid.isPending ? "Recording…" : "Record as Paid"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Booking Confirm Dialog */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-red-600">
              <Trash2 size={18} /> Delete Booking
            </DialogTitle>
            <DialogDescription>
              This will permanently delete <strong>{booking.clientName}</strong> (Booking #{booking.id}) and all associated notes, documents, amendments, refunds, and cancellations. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowDeleteConfirm(false)}>Cancel</Button>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={deleteBookingMutation.isPending}
              onClick={async () => {
                try {
                  await deleteBookingMutation.mutateAsync({ id: bookingId });
                  toast.success(`Booking "${booking.clientName}" deleted.`);
                  window.location.href = "/pipeline";
                } catch (err: any) {
                  toast.error(err.message || "Failed to delete booking");
                }
              }}
            >
              {deleteBookingMutation.isPending ? <Loader2 size={14} className="animate-spin mr-2" /> : <Trash2 size={14} className="mr-2" />}
              Delete Permanently
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Merge Booking Dialog */}
      <Dialog open={showMergeDialog} onOpenChange={(open) => { if (!open) { setShowMergeDialog(false); setMergeTarget(null); setMergeSearchQuery(""); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <GitMerge size={18} /> Merge into Another Booking
            </DialogTitle>
            <DialogDescription>
              Search for the booking to merge <strong>{booking.clientName} (#{booking.id})</strong> into. All documents, notes, amendments, refunds, and cancellations from this booking will be moved to the target, and this booking will be deleted.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                className="w-full pl-8 pr-4 py-2 text-sm border rounded-md bg-background"
                placeholder="Search by client name, PTS ref, or TD ref..."
                value={mergeSearchQuery}
                onChange={(e) => { setMergeSearchQuery(e.target.value); setMergeTarget(null); }}
                autoFocus
              />
            </div>
            {mergeSearchQuery.length >= 2 && (
              <div className="border rounded-md overflow-hidden max-h-48 overflow-y-auto">
                {mergeSearchFiltered.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">No bookings found</p>
                ) : mergeSearchFiltered.map((r: any) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`w-full text-left px-3 py-2.5 text-sm hover:bg-muted flex items-center justify-between ${
                      mergeTarget?.id === r.id ? 'bg-amber-50 border-l-2 border-amber-400' : ''
                    }`}
                    onClick={() => setMergeTarget({ id: r.id, clientName: r.clientName })}
                  >
                    <div>
                      <p className="font-medium">{r.clientName}</p>
                      <p className="text-xs text-muted-foreground">#{r.id} · {r.currentStage}</p>
                    </div>
                    {mergeTarget?.id === r.id && <span className="text-amber-600 text-xs font-semibold">Selected</span>}
                  </button>
                ))}
              </div>
            )}
            {mergeTarget && (
              <div className="p-3 rounded-lg text-sm" style={{ background: '#fffbeb', border: '1px solid #fcd34d' }}>
                <p className="font-medium text-amber-800">Merge summary:</p>
                <p className="text-amber-700 mt-1">
                  <strong>{booking.clientName} (#{booking.id})</strong> → <strong>{mergeTarget.clientName} (#{mergeTarget.id})</strong>
                </p>
                <p className="text-xs text-amber-600 mt-1">Booking #{booking.id} will be permanently deleted after the merge.</p>
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setShowMergeDialog(false); setMergeTarget(null); setMergeSearchQuery(""); }}>Cancel</Button>
            <Button
              disabled={!mergeTarget || mergeBookingMutation.isPending}
              className="bg-amber-500 text-white hover:bg-amber-600"
              onClick={async () => {
                if (!mergeTarget) return;
                try {
                  await mergeBookingMutation.mutateAsync({ sourceId: bookingId, targetId: mergeTarget.id });
                  toast.success(`Merged into ${mergeTarget.clientName} (#${mergeTarget.id}).`);
                  window.location.href = `/bookings/${mergeTarget.id}`;
                } catch (err: any) {
                  toast.error(err.message || "Failed to merge bookings");
                }
              }}
            >
              {mergeBookingMutation.isPending ? <Loader2 size={14} className="animate-spin mr-2" /> : <GitMerge size={14} className="mr-2" />}
              Merge &amp; Delete Source
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Task dialog */}
      {createTaskOpen && (
        <TaskFormDialog
          open={createTaskOpen}
          onClose={() => setCreateTaskOpen(false)}
          onSaved={() => setCreateTaskOpen(false)}
          adminUsers={adminUsers as { id: number; name: string }[]}
          defaultAssigneeId={user?.id}
          prefillBooking={{
            id: booking.id,
            label: `${booking.clientName} (#${booking.id})`,
          }}
        />
      )}
      <ReimbursementAwaitingAgentDialog
        open={!!awaitingReimbursementTarget}
        target={awaitingReimbursementTarget ? {
          id: awaitingReimbursementTarget.id,
          supplierName: awaitingReimbursementTarget.supplierName,
          clientName: booking?.clientName,
        } : null}
        isPending={awaitReimbursementAgent.isPending}
        onClose={() => setAwaitingReimbursementTarget(null)}
        onSubmit={({ note, nextFollowUpAt }) => {
          if (!awaitingReimbursementTarget || !nextFollowUpAt) return;
          awaitReimbursementAgent.mutate({ id: awaitingReimbursementTarget.id, note, nextFollowUpAt });
        }}
      />
    </div>
  );
}

// ─── Admin Booking Documents Section ─────────────────────────────────────────
function AdminBookingDocumentsSection({ bookingId }: { bookingId: number }) {
  const utils = trpc.useUtils();
  const { data: docs = [], isLoading } = trpc.bookingDocs.list.useQuery({ bookingId }, { staleTime: 0 });

  const [uploading, setUploading] = useState(false);
  const [docType, setDocType] = useState<'invoice' | 'atol' | 'other'>('invoice');
  const [displayName, setDisplayName] = useState('Invoice');
  const [showForm, setShowForm] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Rename state
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const uploadMutation = trpc.bookingDocs.upload.useMutation({
    onSuccess: () => {
      toast.success('Document uploaded');
      utils.bookingDocs.list.invalidate({ bookingId });
      setShowForm(false);
      setDisplayName('Invoice');
      setDocType('invoice');
      if (fileRef.current) fileRef.current.value = '';
    },
    onError: (e) => toast.error(e.message || 'Upload failed'),
  });

  const renameMutation = trpc.bookingDocs.rename.useMutation({
    onSuccess: () => {
      toast.success('Document renamed');
      utils.bookingDocs.list.invalidate({ bookingId });
      setRenamingId(null);
    },
    onError: (e) => toast.error(e.message || 'Rename failed'),
  });

  const deleteMutation = trpc.bookingDocs.delete.useMutation({
    onSuccess: () => {
      toast.success('Document deleted');
      utils.bookingDocs.list.invalidate({ bookingId });
    },
    onError: (e) => toast.error(e.message || 'Delete failed'),
  });

  const handleUpload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { toast.error('Please select a file'); return; }
    if (!displayName.trim()) { toast.error('Please enter a document name'); return; }
    setUploading(true);
    try {
      const ab = await file.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let binary = '';
      for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
      const base64 = btoa(binary);
      await uploadMutation.mutateAsync({
        bookingId,
        docType,
        displayName: displayName.trim(),
        fileBase64: base64,
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        fileSize: file.size,
      });
    } finally {
      setUploading(false);
    }
  };

  const docTypeLabel = (t: string) =>
    t === 'invoice' ? 'Invoice' : t === 'atol' ? 'ATOL Certificate' : 'Other';

  const docTypeBadgeStyle = (t: string) => {
    if (t === 'invoice') return { background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' };
    if (t === 'atol') return { background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0' };
    return { background: '#f9fafb', color: '#374151', border: '1px solid #e5e7eb' };
  };

  return (
    <Card className="portal-panel">
      <CardHeader className="pb-2">
        <div className="min-w-0 flex-wrap flex items-center justify-between">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-primary" />
            Booking Documents
          </CardTitle>
          <Button size="sm" variant="outline" onClick={() => setShowForm((v) => !v)}>
            <Upload className="h-3.5 w-3.5 mr-1.5" />
            Upload Document
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Upload form */}
        {showForm && (
          <div className="rounded-md border p-4 space-y-3 bg-muted/30">
            <p className="text-sm font-medium">Upload a document to this booking</p>
            <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Document type</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={docType}
                  onChange={(e) => {
                    const t = e.target.value as 'invoice' | 'atol' | 'other';
                    setDocType(t);
                    setDisplayName(t === 'invoice' ? 'Invoice' : t === 'atol' ? 'ATOL Certificate' : '');
                  }}
                >
                  <option value="invoice">Invoice</option>
                  <option value="atol">ATOL Certificate</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Document name <span className="text-destructive">*</span></Label>
                <Input
                  placeholder="e.g. Invoice – Jet2 Holidays"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={255}
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">File</Label>
              <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png" className="block w-full text-sm text-muted-foreground file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-xs file:font-medium file:bg-primary/10 file:text-primary cursor-pointer" />
              <p className="text-xs text-muted-foreground">Accepted formats: PDF, JPG, PNG</p>
            </div>
            <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
              <Button size="sm" onClick={handleUpload} disabled={uploading || uploadMutation.isPending}>
                {(uploading || uploadMutation.isPending) ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Upload className="h-3.5 w-3.5 mr-1.5" />}
                Upload
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </div>
        )}

        {/* Document list */}
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading documents…</p>
        ) : docs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No documents uploaded yet.</p>
        ) : (
          <div className="space-y-2">
            {(docs as any[]).map((doc) => (
              <div key={doc.id} className="flex items-start justify-between gap-3 rounded-md border px-3 py-2.5 text-sm">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <FileText className="h-4 w-4 text-muted-foreground shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    {renamingId === doc.id ? (
                      <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex items-center gap-2">
                        <Input
                          className="h-7 text-sm"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') renameMutation.mutate({ docId: doc.id, displayName: renameValue });
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          maxLength={255}
                          autoFocus
                        />
                        <Button size="sm" className="h-7 px-2" onClick={() => renameMutation.mutate({ docId: doc.id, displayName: renameValue })} disabled={renameMutation.isPending}>
                          {renameMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setRenamingId(null)}>
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ) : (
                      <p className="font-medium truncate">{doc.displayName}</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Uploaded by {doc.uploadedByName ?? 'Unknown'} · {format(new Date(doc.createdAt), 'dd MMM yyyy')}
                      {doc.fileSize ? ` · ${(doc.fileSize / 1024).toFixed(0)} KB` : ''}
                    </p>
                  </div>
                </div>
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex items-center gap-1.5 shrink-0">
                  <span style={{ ...docTypeBadgeStyle(doc.docType), borderRadius: '4px', padding: '2px 8px', fontSize: '11px', fontWeight: 700 }}>
                    {docTypeLabel(doc.docType)}
                  </span>
                  <a href={resolveDocUrl(doc.fileUrl, doc.fileKey) ?? '#'} target="_blank" rel="noopener noreferrer">
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0" title="Download">
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                  </a>
                  <Button
                    size="sm" variant="ghost" className="h-7 w-7 p-0" title="Rename"
                    onClick={() => { setRenamingId(doc.id); setRenameValue(doc.displayName); }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm" variant="ghost" className="h-7 w-7 p-0 text-destructive hover:text-destructive" title="Delete"
                    onClick={() => {
                      if (confirm(`Delete "${doc.displayName}"? This cannot be undone.`)) {
                        deleteMutation.mutate({ docId: doc.id });
                      }
                    }}
                    disabled={deleteMutation.isPending}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
