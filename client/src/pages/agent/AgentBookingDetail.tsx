import { useState, useRef } from "react";
import CopyableRef from "@/components/CopyableRef";
import { FlightRequestForm } from "@/components/FlightRequestForm";
import { trpc } from "@/lib/trpc";
import { resolveDocUrl } from "@/lib/docUrl";
import { useParams, Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ArrowLeft, Send, Upload, FileText, Loader2, Calendar,
  CheckCircle2, Circle, AlertCircle, Sparkles, TrendingUp, Clock,
  RefreshCw, Pencil, User, Check, X, Trash2, Plane,
  CreditCard, Copy, ExternalLink, Paperclip, FolderOpen, Download, Zap, AlertTriangle, Wallet
} from "lucide-react";
import { format, differenceInDays, isPast } from "date-fns";
import { useAuth } from "@/_core/hooks/useAuth";
import BusinessStaffOwnerPanel from "@/pages/business/BusinessStaffOwnerPanel";
import { useBusinessStaffBookingAccess } from "@/pages/business/BusinessStaffPortalLayout";

// Render note content: @mentions highlighted, [Attachment: name](url) as clickable links
function NoteContent({ content, textColor }: { content: string; textColor?: string }) {
  const parts = content.split(/(\[Attachment:[^\]]+\]\([^)]+\))/g);
  return (
    <p className="whitespace-pre-wrap">
      {parts.map((part, i) => {
        const attachMatch = part.match(/^\[Attachment:\s*([^\]]+)\]\(([^)]+)\)$/);
        if (attachMatch) {
          const [, fileName, url] = attachMatch;
          return (
            <a
              key={i}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
              style={{ color: textColor ?? "#25736F" }}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
              {fileName.trim()}
            </a>
          );
        }
        return part;
      })}
    </p>
  );
}

// ─── Agent Payments Card ─────────────────────────────────────────────────────
function AgentPaymentsCard({ bookingId, booking }: { bookingId: number; booking: any }) {
  const { canManage } = useBusinessStaffBookingAccess();
  const utils = trpc.useUtils();
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [amount, setAmount] = useState("");
  const [amountError, setAmountError] = useState("");
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const { data: links = [], isLoading } = trpc.payments.listForBooking.useQuery({ bookingId });

  const createLink = trpc.payments.createLink.useMutation({
    onSuccess: (data) => {
      setCreatedLink(data.payUrl);
      setAmount("");
      utils.payments.listForBooking.invalidate({ bookingId });
    },
    onError: (err) => toast.error(err.message || "Failed to create payment link"),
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
    createLink.mutate({ bookingId, amountPounds: amount, origin: window.location.origin });
  }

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
    <Card className="portal-panel" style={{ border: '2px solid #B6DDD8' }}>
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
          <p className="text-sm text-muted-foreground italic">No payment links yet. Generate one to send to your client.</p>
        )}
        {links.map((link) => (
          <div key={link.id} className="border rounded-lg p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sm">£{(link.amountPence / 100).toFixed(2)}</span>
              {statusBadge(link.status)}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Ref: {link.orderRef}</span>
              <span>· {new Date(link.createdAt).toLocaleDateString()}</span>
            </div>
            {link.paidAt && (
              <p className="text-xs text-emerald-600">Paid: {new Date(link.paidAt).toLocaleString()}</p>
            )}
            {link.status === "pending" && link.expiresAt && (
              <p className={`text-xs ${new Date() > new Date(link.expiresAt) ? "text-red-500 font-medium" : "text-muted-foreground"}`}>
                {new Date() > new Date(link.expiresAt) ? "Expired — generate a new link" : `Expires: ${new Date(link.expiresAt).toLocaleString()}`}
              </p>
            )}
            {link.ppsTransactionId && link.ppsTransactionId !== 'MANUAL' && (
              <p className="text-xs text-muted-foreground font-mono">Txn: {link.ppsTransactionId}</p>
            )}
            {link.status === "pending" && new Date() <= new Date(link.expiresAt!) && (
              <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-xs gap-1"
                  onClick={() => copyLink(`${window.location.origin}/api/pay/${link.id}`)}
                >
                  <Copy size={11} /> {copied ? 'Copied!' : 'Copy Link'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-xs gap-1"
                  onClick={() => window.open(`${window.location.origin}/api/pay/${link.id}`, '_blank')}
                >
                  <ExternalLink size={11} /> Open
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
                <p className="text-sm text-emerald-800 font-medium">Payment link created. Share the URL below with your client.</p>
              </div>
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">Payment URL (share with client)</Label>
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
                  <Input value={createdLink} readOnly className="text-xs font-mono" />
                  <Button size="sm" variant="outline" onClick={() => copyLink(createdLink)} className="shrink-0">
                    {copied ? <CheckCircle2 size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => window.open(createdLink, '_blank')} className="shrink-0">
                    <ExternalLink size={14} />
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button onClick={() => { setShowCreateModal(false); setCreatedLink(null); }}>Done</Button>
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
                <Label htmlFor="agent-pay-amount">Amount (£)</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">£</span>
                  <Input
                    id="agent-pay-amount"
                    className="pl-7"
                    placeholder="e.g. 1500.00"
                    value={amount}
                    onChange={(e) => { setAmount(e.target.value); if (amountError) validateAmount(e.target.value); }}
                    onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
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

// The visible pipeline stages for agents (simplified)
const PIPELINE_STEPS = [
  { stage: "New Booking",            label: "Registered" },
  { stage: "Creating own PTS file",  label: "PTS File" },
  { stage: "Added to PTS",           label: "Added to PTS" },
  { stage: "Commission Claimable",   label: "Commission Ready" },
  { stage: "Commission Claimed",     label: "Claimed" },
  { stage: "Commission Due for Payment", label: "Due for Payment" },
  { stage: "Commission Paid",        label: "Paid" },
];

const STAGE_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  "New Booking":           { label: "New",                  color: "#414141", bg: "#FFF6ED" },
  "Creating own PTS file": { label: "Creating PTS",         color: "#414141", bg: "#e0e7ff" },
  "Incomplete Booking":         { label: "Incomplete Booking",        color: "#92400e", bg: "#fef3c7" },
  "Query":                 { label: "Query — Action Needed",color: "#92400e", bg: "#fef9c3" },
  "Reimb Docs Missing":    { label: "Docs Missing",         color: "#991b1b", bg: "#fee2e2" },
  "Urgent/Reimb":          { label: "Urgent",               color: "#991b1b", bg: "#fecaca" },
  "T/O Package":           { label: "T/O Package",          color: "#5b21b6", bg: "#ede9fe" },
  "DP":                    { label: "DP",                   color: "#9d174d", bg: "#fce7f3" },
  "Added to PTS":          { label: "Added to PTS",         color: "#065f46", bg: "#d1fae5" },
  "Commission Claimable":  { label: "Commission Ready",     color: "#065f46", bg: "#70FFE8" },
  "Commission Claimed":    { label: "Commission Claimed",   color: "#064e3b", bg: "#a7f3d0" },
  "Commission Due for Payment": { label: "Due for Payment", color: "#1d4ed8", bg: "#dbeafe" },
  "Commission Paid":       { label: "Commission Paid",      color: "#166534", bg: "#dcfce7" },
  "Cancelled":             { label: "Cancelled",            color: "#6b7280", bg: "#f3f4f6" },
  "Holding Accounts":      { label: "Holding",              color: "#92400e", bg: "#fef3c7" },
};

// Only show action-required banner for stages where agent genuinely needs to act
const ATTENTION_STAGES = new Set(["Query", "Reimb Docs Missing"]);

function getPipelineProgress(currentStage: string): number {
  const idx = PIPELINE_STEPS.findIndex((s) => s.stage === currentStage);
  if (idx >= 0) return idx;
  // Intermediate stages map to step 1 (between registered and added to PTS)
  return 1;
}

export default function AgentBookingDetail() {
  const { id } = useParams<{ id: string }>();
  const bookingId = Number(id);
  const { user } = useAuth();
  const { isBusinessStaff, canManage } = useBusinessStaffBookingAccess();
  const [noteContent, setNoteContent] = useState("");
  const [isSendingNote, setIsSendingNote] = useState(false);
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [editingCommission, setEditingCommission] = useState(false);
  const [commissionInput, setCommissionInput] = useState("");
  // Gross selling price editing state
  const [editingGrossData, setEditingGrossData] = useState(false);
  const [grossCostInput, setGrossCostInput] = useState("");
  const [grossCommissionInput, setGrossCommissionInput] = useState("");
  const [messageAttachments, setMessageAttachments] = useState<File[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const messageFileRef = useRef<HTMLInputElement>(null);
  // Per-item doc upload state: maps reimbItemId -> uploading boolean
  const [uploadingItemId, setUploadingItemId] = useState<number | null>(null);
  const [expandedItemId, setExpandedItemId] = useState<number | null>(null);
  // Request additional reimbursement form state
  const [showAddReimb, setShowAddReimb] = useState(false);
  const [reimbDisclaimerOpen, setReimbDisclaimerOpen] = useState(false);
  const [reimbDisclaimerAccepted, setReimbDisclaimerAccepted] = useState(false);
  const [addReimbCount, setAddReimbCount] = useState(1);
  const [addReimbItems, setAddReimbItems] = useState<{ supplierName: string; amount: string; files: File[]; jltCompanyCard: boolean }[]>([{ supplierName: "", amount: "", files: [], jltCompanyCard: false }]);
  const [jltCardConfirmIdx, setJltCardConfirmIdx] = useState<number | null>(null);
  const [isSubmittingReimb, setIsSubmittingReimb] = useState(false);
  const addReimbFileRefs = useRef<(HTMLInputElement | null)[]>([]);

  // PTS details editing (only in Creating own PTS file stage)
  const [flightFormOpen, setFlightFormOpen] = useState(false);
  const [editingPts, setEditingPts] = useState(false);
  const [ptsRefInput, setPtsRefInput] = useState("");
  const [paymentDateInput, setPaymentDateInput] = useState("");

  // TD reference (one-time set by agent)
  const [editingTdRef, setEditingTdRef] = useState(false);
  const [tdRefInput, setTdRefInput] = useState("");
  // Orbit / CRM reference
  const [editingCrmRef, setEditingCrmRef] = useState(false);
  const [crmRefInput, setCrmRefInput] = useState("");

  const utils = trpc.useUtils();
  const { data: booking, isLoading } = trpc.bookings.byId.useQuery({ id: bookingId });
  const { data: topUpRequests = [], isError: isTopUpRequestsError } = trpc.commissionClaims.myTopUpRequests.useQuery(undefined, {
    enabled: !isBusinessStaff && Number.isInteger(bookingId) && bookingId > 0,
  });
  const bookingTopUpRequests = isBusinessStaff || isTopUpRequestsError ? [] : topUpRequests.filter((request) => request.bookingId === bookingId);
  const { data: notes = [], refetch: refetchNotes } = trpc.notes.list.useQuery({ bookingId });
  const { data: amendments = [] } = trpc.amendments.byBooking.useQuery({ bookingId });
  const { data: refunds = [] } = trpc.refunds.byBooking.useQuery({ bookingId });
  const { data: reimbItems = [], refetch: refetchReimbItems } = trpc.reimbursements.getByBooking.useQuery({ bookingId });
  const addNote = trpc.notes.add.useMutation();
  const addLateReimb = trpc.reimbursements.addLate.useMutation();
  const uploadItemDoc = trpc.reimbursements.uploadItemDoc.useMutation();
  const updatePtsDetails = trpc.bookings.updatePtsDetails.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      setEditingPts(false);
      toast.success("PTS details saved");
    },
    onError: (e) => toast.error(e.message),
  });

  const setTopdogRef = trpc.bookings.setTopdogRef.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      setEditingTdRef(false);
      setTdRefInput("");
      toast.success("Topdog reference saved");
    },
    onError: (e) => toast.error(e.message),
  });

  const handleSaveTdRef = () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    if (!tdRefInput.trim()) { toast.error("Please enter a TD reference"); return; }
    setTopdogRef.mutate({ bookingId, topdogRef: tdRefInput.trim() });
  };

  const setCrmRef = trpc.bookings.setCrmRef.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      setEditingCrmRef(false);
      setCrmRefInput("");
      toast.success("Orbit reference saved");
    },
    onError: (e) => toast.error(e.message),
  });

  const handleSaveCrmRef = () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    if (!crmRefInput.trim()) { toast.error("Please enter an Orbit reference"); return; }
    setCrmRef.mutate({ bookingId, crmRef: crmRefInput.trim() });
  };

  const handleSavePtsDetails = () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    updatePtsDetails.mutate({
      bookingId,
      ptsRef: ptsRefInput.trim() || undefined,
      finalSupplierPaymentDate: paymentDateInput ? new Date(paymentDateInput) : undefined,
    });
  };

  // F&F Voucher
  const applyFnfVoucher = trpc.fnf.applyToBooking.useMutation({
    onSuccess: (res) => {
      utils.bookings.byId.invalidate({ id: bookingId });
      if (!isBusinessStaff) utils.fnf.getBalance.invalidate();
      toast.success(`Friends & Family voucher applied. ${res.remaining} remaining.`);
    },
    onError: (e: any) => toast.error(e.message || "Failed to apply voucher"),
  });

  const togglePreAuth = trpc.bookings.togglePreAuth.useMutation({
    onSuccess: () => {
      utils.bookings.byId.invalidate({ id: bookingId });
      toast.success("Pre-authorisation updated");
    },
    onError: (e: any) => toast.error(e.message || "Failed to update pre-authorisation"),
  });

  const updateCommission = trpc.bookings.updateCommission.useMutation({
    onSuccess: () => {
      toast.success("Commission amount saved");
      setEditingCommission(false);
      utils.bookings.byId.invalidate({ id: bookingId });
      refetchNotes();
    },
    onError: (err: any) => toast.error(err.message || "Failed to save commission"),
  });

  const handleSaveCommission = () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    const val = parseFloat(commissionInput);
    if (isNaN(val) || val < 0) { toast.error("Please enter a valid amount"); return; }
    updateCommission.mutate({ bookingId, expectedCommission: val });
  };

  const updateGrossData = trpc.bookings.updateGrossData.useMutation({
    onSuccess: () => {
      toast.success("Gross selling price saved");
      setEditingGrossData(false);
      utils.bookings.byId.invalidate({ id: bookingId });
    },
    onError: (err: any) => toast.error(err.message || "Failed to save gross selling price"),
  });

  const handleSaveGrossData = () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    const gc = parseFloat(grossCostInput);
    const ec = parseFloat(grossCommissionInput);
    if (isNaN(gc) || gc <= 0) { toast.error("Please enter a valid gross selling price"); return; }
    if (isNaN(ec) || ec < 0) { toast.error("Please enter a valid commission amount"); return; }
    if (ec >= gc) { toast.error("Commission cannot be equal to or greater than the gross selling price"); return; }
    updateGrossData.mutate({ bookingId, grossCost: gc, expectedCommission: ec });
  };

  const uploadMessageDoc = trpc.bookings.uploadMessageDoc.useMutation();

  const handleSendNote = async () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    if (!noteContent.trim() && messageAttachments.length === 0) return;
    setIsSendingNote(true);
    try {
      // Upload any attachments first, then include links in the message
      let content = noteContent.trim();
      if (messageAttachments.length > 0) {
        const uploadedLinks: string[] = [];
        for (const file of messageAttachments) {
          const arrayBuffer = await file.arrayBuffer();
          const uint8 = new Uint8Array(arrayBuffer);
          const base64 = btoa(Array.from(uint8).map(b => String.fromCharCode(b)).join(''));
          const result = await uploadMessageDoc.mutateAsync({
            bookingId,
            fileBase64: base64,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
          });
          uploadedLinks.push(`[Attachment: ${file.name}](${result.url})`);
        }
        content = content ? `${content}\n\n${uploadedLinks.join('\n')}` : uploadedLinks.join('\n');
      }
      await addNote.mutateAsync({ bookingId, content, isInternal: false });
      setNoteContent("");
      setMessageAttachments([]);
      await refetchNotes();
      toast.success(messageAttachments.length > 0 ? "Message & attachment(s) sent" : "Message sent");
    } catch (err: any) {
      toast.error(err.message || "Failed to send message");
    } finally {
      setIsSendingNote(false);
    }
  };

  const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
  const ALLOWED_EXTS = ['.pdf', '.jpg', '.jpeg', '.png'];
  const isAllowed = (f: File) => ALLOWED_TYPES.includes(f.type) || ALLOWED_EXTS.includes('.' + f.name.split('.').pop()?.toLowerCase());

  const handleItemDocUpload = async (e: React.ChangeEvent<HTMLInputElement>, itemId: number) => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    const invalidFile = files.find(f => !isAllowed(f));
    if (invalidFile) { toast.error(`${invalidFile.name} is not allowed — only PDF, JPG, or PNG files are accepted`); return; }
    const oversized = files.find(f => f.size > 10 * 1024 * 1024);
    if (oversized) { toast.error(`${oversized.name} is over 10MB — please compress it first`); return; }
    setUploadingItemId(itemId);
    try {
      for (const file of files) {
        const arrayBuffer = await file.arrayBuffer();
        const uint8 = new Uint8Array(arrayBuffer);
        const base64 = btoa(Array.from(uint8).map(b => String.fromCharCode(b)).join(''));
        await uploadItemDoc.mutateAsync({
          reimbursementItemId: itemId,
          bookingId,
          fileUrl: `data:${file.type};base64,${base64}`,
          fileKey: `reimb-item-${itemId}-${Date.now()}-${file.name}`,
          fileName: file.name,
        });
      }
      await refetchReimbItems();
      toast.success(files.length > 1 ? `${files.length} documents uploaded — the JLT team has been notified` : "Document uploaded — the JLT team has been notified");
    } catch (err: any) {
      toast.error(err.message || "Upload failed");
    } finally {
      setUploadingItemId(null);
      e.target.value = "";
    }
  };

  const handleAddReimbCountChange = (n: number) => {
    setAddReimbCount(n);
    setAddReimbItems(prev => {
      const next = [...prev];
      while (next.length < n) next.push({ supplierName: "", amount: "", files: [], jltCompanyCard: false });
      return next.slice(0, n);
    });
  };

  const handleSubmitAdditionalReimb = async () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    const valid = addReimbItems.every(i => i.supplierName.trim() && parseFloat(i.amount) > 0);
    if (!valid) { toast.error("Please fill in all supplier names and amounts"); return; }
    const missingDoc = addReimbItems.findIndex(i => i.files.length === 0);
    if (missingDoc !== -1) {
      toast.error(`Please attach at least one document for item ${missingDoc + 1} (${addReimbItems[missingDoc].supplierName || 'supplier'})`);
      return;
    }
    setIsSubmittingReimb(true);
    try {
      // Step 1: create the reimbursement items
      const created = await addLateReimb.mutateAsync({
        bookingId,
        items: addReimbItems.map(i => ({ supplierName: i.supplierName.trim(), amount: parseFloat(i.amount), jltCompanyCard: i.jltCompanyCard ?? false })),
      });
      // Step 2: upload a doc for each item
      const createdItems: any[] = Array.isArray(created) ? created : [];
      for (let idx = 0; idx < addReimbItems.length; idx++) {
        const files = addReimbItems[idx].files;
        const itemId = createdItems[idx]?.id;
        if (!itemId) continue;
        for (const file of files) {
          const arrayBuffer = await file.arrayBuffer();
          const uint8 = new Uint8Array(arrayBuffer);
          const base64 = btoa(Array.from(uint8).map(b => String.fromCharCode(b)).join(''));
          await uploadItemDoc.mutateAsync({
            reimbursementItemId: itemId,
            bookingId,
            fileUrl: `data:${file.type};base64,${base64}`,
            fileKey: `reimb-item-${itemId}-${Date.now()}-${file.name}`,
            fileName: file.name,
          });
        }
      }
      await refetchReimbItems();
      setShowAddReimb(false);
      setAddReimbItems([{ supplierName: "", amount: "", files: [], jltCompanyCard: false }]);
      setAddReimbCount(1);
      toast.success("Reimbursement request submitted with documents — the JLT team has been notified");
    } catch (err: any) {
      toast.error(err.message || "Failed to submit reimbursement");
    } finally {
      setIsSubmittingReimb(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="animate-spin" size={32} style={{ color: '#B6DDD8' }} />
      </div>
    );
  }

  if (!booking) {
    return <div className="text-center py-20 text-muted-foreground">Booking not found.</div>;
  }

  const badge = STAGE_BADGE[booking.currentStage] ?? { label: booking.currentStage, color: "#414141", bg: "#f3f4f6" };
  const isCancelled = booking.currentStage === "Cancelled";
  const needsAction = ATTENTION_STAGES.has(booking.currentStage);
  const isCommissionReady = booking.currentStage === "Commission Claimable";
  // Items that have no docs uploaded yet (pending or late items that still need evidence)
  const itemsMissingDocs = reimbItems.filter((item: any) => !item.docs || item.docs.length === 0);
  const hasUndocumentedReimbs = itemsMissingDocs.length > 0;
  const sharedNotes = notes.filter(n => !n.isInternal);

  const daysUntilDeparture = differenceInDays(new Date(booking.departureDate), new Date());
  const departed = isPast(new Date(booking.departureDate));

  const pipelineStep = getPipelineProgress(booking.currentStage);

  return (
    <div className="portal-page portal-v2-page min-w-0 max-w-[96rem] mx-auto space-y-5 break-words">
      {/* Reimbursement document requirements modal */}
      <Dialog open={reimbDisclaimerOpen} onOpenChange={() => {}}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg" onPointerDownOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle size={18} className="shrink-0" />
              Before you submit your reimbursement request
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            <p className="text-muted-foreground">To process your reimbursement, we require the following two documents to be uploaded with your request:</p>
            <div className="rounded-lg border divide-y">
              <div className="p-4 space-y-2">
                <p className="font-semibold text-foreground">1. Confirmation or Invoice Document</p>
                <p className="text-muted-foreground">This must clearly show:</p>
                <ul className="list-disc list-inside text-muted-foreground space-y-1 ml-1">
                  <li>The supplier name</li>
                  <li>The client's name</li>
                  <li>The amount paid</li>
                </ul>
              </div>
              <div className="p-4 space-y-2">
                <p className="font-semibold text-foreground">2. Proof of Payment (Banking Screenshot)</p>
                <p className="text-muted-foreground">This must:</p>
                <ul className="list-disc list-inside text-muted-foreground space-y-1 ml-1">
                  <li>Match the supplier name and amount shown on the confirmation/invoice</li>
                  <li>Show the payment as <strong className="text-foreground">cleared</strong> — payments showing as "Pending" will not be accepted</li>
                </ul>
              </div>
            </div>
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3">
              <p className="text-amber-900 text-sm font-medium">⚠ Important</p>
              <p className="text-amber-800 text-sm mt-1">Reimbursement requests submitted without both documents, or with a payment that has not yet cleared, will be returned to you and will delay processing.</p>
            </div>
            <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3">
              <Checkbox
                id="reimb-disclaimer-accept"
                checked={reimbDisclaimerAccepted}
                onCheckedChange={(v) => setReimbDisclaimerAccepted(!!v)}
                className="mt-0.5 shrink-0"
              />
              <label htmlFor="reimb-disclaimer-accept" className="text-sm text-amber-900 cursor-pointer leading-snug">
                I confirm that I have the required documents ready to upload and that my payment has cleared.
              </label>
            </div>
          </div>
          <DialogFooter className="portal-action-row max-sm:flex-col max-sm:items-stretch gap-2 flex-col sm:flex-row">
            <Button variant="outline" onClick={() => setReimbDisclaimerOpen(false)}>Cancel</Button>
            <Button
              disabled={!reimbDisclaimerAccepted}
              onClick={() => { setReimbDisclaimerOpen(false); setShowAddReimb(true); }}
              style={reimbDisclaimerAccepted ? { background: '#25736F', color: '#FFFFFF' } : {}}
              className="font-semibold"
            >
              I understand — Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Header */}
      <div className="portal-page-header min-w-0 flex-wrap flex items-center gap-3">
        <Link href="/dashboard">
          <Button variant="ghost" size="sm" className="gap-2"><ArrowLeft size={16} />My Bookings</Button>
        </Link>
        <div className="space-y-1 flex-1 min-w-0">
          <p className="portal-v2-eyebrow">Booking overview</p>
          <h1 className="text-xl font-bold">{booking.clientName}</h1>
          <p className="text-sm text-muted-foreground">Booking #{booking.id}{(booking as any).destination && <> · {(booking as any).destination}</>}{(booking as any).passengers != null && <> · {(booking as any).passengers} travellers</>}{(booking as any).numberOfNights != null && <> · {(booking as any).numberOfNights} nights</>}</p>
        </div>
        <span className="px-3 py-1 rounded-full text-sm font-medium flex-shrink-0"
          style={{ background: badge.bg, color: badge.color }}>
          {badge.label}
        </span>
      </div>

      {bookingTopUpRequests.length > 0 && (
        <section aria-labelledby="booking-top-up-heading" className="min-w-0 flex-wrap flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Wallet size={17} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0">
              <h2 id="booking-top-up-heading" className="text-sm font-semibold">Top-up</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">If you've made the transfer, let JLT know so we can review it.</p>
              {bookingTopUpRequests.map((request) => Number.isSafeInteger(request.topUpAmountPence) && Number(request.topUpAmountPence) > 0 ? <p key={request.id} className="mt-1 text-xs font-medium">Requested top-up: £{(Number(request.topUpAmountPence) / 100).toFixed(2)}</p> : null)}
            </div>
          </div>
          <Button asChild size="sm" className="shrink-0 bg-[#047857] font-semibold text-white hover:bg-[#065f46]">
            <Link href={`/commissions?tab=top-up&booking=${bookingId}`} aria-label={`I’ve topped up — notify JLT for booking #${bookingId}, ${booking.clientName}`}>I’ve topped up — notify JLT</Link>
          </Button>
        </section>
      )}
<section aria-label="Booking references" className="grid gap-2 md:grid-cols-2">
        <div hidden className="hidden rounded-lg p-2.5 border" style={{ background: '#f9fafb' }}>
          <p className="text-xs text-muted-foreground mb-1 font-semibold flex items-center justify-between">
            <span>Topdog Ref</span>
            {!booking.topdogRef && !editingTdRef && (
              <button
                onClick={() => { setTdRefInput(""); setEditingTdRef(true); }}
                className="text-[10px] underline opacity-60 hover:opacity-100"
              >
                Add
              </button>
            )}
          </p>
          {editingTdRef ? (
            <div className="space-y-2 mt-1">
              <Input
                value={tdRefInput}
                onChange={(e) => setTdRefInput(e.target.value)}
                placeholder="e.g. TD123456"
                className="h-7 text-xs"
                onKeyDown={(e) => { if (e.key === 'Enter') handleSaveTdRef(); if (e.key === 'Escape') setEditingTdRef(false); }}
                autoFocus
              />
              <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-1">
                <Button size="sm" className="h-6 text-xs px-2" onClick={handleSaveTdRef} disabled={!canManage || setTopdogRef.isPending}>
                  {setTopdogRef.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
                </Button>
                <Button size="sm" variant="ghost" className="h-6 text-xs px-2" onClick={() => setEditingTdRef(false)}>Cancel</Button>
              </div>
            </div>
          ) : booking.topdogRef ? (
            <div className="space-y-0.5">
              <CopyableRef value={booking.topdogRef} label="Topdog ref" />
              <p className="text-[10px] text-muted-foreground">To amend, please contact an admin.</p>
            </div>
          ) : (
            <span className="italic text-muted-foreground text-sm">Not set</span>
          )}
        </div>

        {/* Orbit Ref card */}
        <div className="rounded-lg p-2.5 border" style={{ background: '#F4FAF9', borderColor: booking.crmRef ? '#B6DDD8' : undefined }}>
          <p className="text-xs text-muted-foreground mb-1 font-semibold flex items-center justify-between">
            <span>Orbit Ref</span>
            {!booking.crmRef && !editingCrmRef && (
              <button
                onClick={() => { setCrmRefInput(""); setEditingCrmRef(true); }}
                className="text-[10px] underline opacity-60 hover:opacity-100"
              >
                Add
              </button>
            )}
          </p>
          {editingCrmRef ? (
            <div className="space-y-2 mt-1">
              <Input
                value={crmRefInput}
                onChange={(e) => setCrmRefInput(e.target.value)}
                placeholder="e.g. ORB-12345"
                className="h-7 text-xs"
                onKeyDown={(e) => { if (e.key === 'Enter') handleSaveCrmRef(); if (e.key === 'Escape') setEditingCrmRef(false); }}
                autoFocus
              />
              <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-1">
                <Button size="sm" className="h-6 text-xs px-2" onClick={handleSaveCrmRef} disabled={!canManage || setCrmRef.isPending}>
                  {setCrmRef.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Save"}
                </Button>
                <Button size="sm" variant="ghost" className="h-6 text-xs px-2" onClick={() => setEditingCrmRef(false)}>Cancel</Button>
              </div>
            </div>
          ) : booking.crmRef ? (
            <div className="space-y-0.5">
              <CopyableRef value={booking.crmRef} label="Orbit ref" />
              <p className="text-[10px] text-muted-foreground">To amend, please contact an admin.</p>
            </div>
          ) : (
            <span className="italic text-muted-foreground text-sm">Not set</span>
          )}
          <p className="mt-1 text-[10px] text-muted-foreground">Do not reuse a reference from another booking.</p>
        </div>

        <div className={`rounded-lg p-2.5 border col-span-1 ${booking.ptsRef ? 'border-[#B6DDD8]' : booking.currentStage === 'Creating own PTS file' ? 'border-amber-300' : ''}`} style={{ background: booking.ptsRef ? '#F4FAF9' : booking.currentStage === 'Creating own PTS file' ? '#fffbeb' : '#f9fafb' }}>
          <p className="text-xs text-muted-foreground mb-1 font-semibold flex items-center justify-between">
            <span>PTS Ref</span>
            {(booking.currentStage === 'Creating own PTS file' || !booking.ptsRef) && !editingPts && (
              <button
                onClick={() => { setPtsRefInput(booking.ptsRef ?? ""); setPaymentDateInput((booking as any).finalSupplierPaymentDate ? new Date((booking as any).finalSupplierPaymentDate).toISOString().split('T')[0] : ""); setEditingPts(true); }}
                className="text-[10px] underline opacity-60 hover:opacity-100"
              >
                {booking.ptsRef ? "Edit" : "Add"}
              </button>
            )}
          </p>
          {editingPts ? (
            <div className="space-y-2 mt-1">
              <div>
                <label className="text-[10px] text-muted-foreground">PTS Reference</label>
                <Input
                  value={ptsRefInput}
                  onChange={(e) => setPtsRefInput(e.target.value)}
                  placeholder="e.g. 2T0119631"
                  className="h-7 text-xs mt-0.5"
                  autoFocus
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground">Final Supplier Payment Date</label>
                <Input
                  type="date"
                  value={paymentDateInput}
                  onChange={(e) => setPaymentDateInput(e.target.value)}
                  className="h-7 text-xs mt-0.5"
                />
              </div>
              <div className="flex items-center gap-1">
                <button onClick={handleSavePtsDetails} disabled={!canManage || updatePtsDetails.isPending} className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-[10px] font-medium">
                  {updatePtsDetails.isPending ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
                </button>
                <button onClick={() => setEditingPts(false)} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-red-50 text-red-600 text-[10px]">
                  <X size={10} /> Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              {booking.ptsRef
                ? <CopyableRef value={booking.ptsRef} label="PTS ref" className="font-semibold text-sm" />
                : <span className="italic text-muted-foreground text-sm">{booking.currentStage === 'Creating own PTS file' ? 'Tap "Add" to enter your PTS ref' : 'Not set yet'}</span>}
              {(booking as any).finalSupplierPaymentDate && (
                <p className="text-[10px] text-muted-foreground mt-1">Payment due: {format(new Date((booking as any).finalSupplierPaymentDate), 'dd MMM yyyy')}</p>
              )}
            </>
          )}
          <p className="mt-1 text-[10px] text-muted-foreground">Do not reuse a reference from another booking.</p>
        </div>


</section>
      <section aria-label="Booking summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl p-3 border" style={{ background: '#FFFFFF' }}>
          <p className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
            <Calendar size={11} /> Departure
          </p>
          <p className="font-semibold text-sm">{format(new Date(booking.departureDate), "dd MMM yyyy")}</p>
          <p className="text-xs mt-0.5" style={{ color: departed ? '#9ca3af' : daysUntilDeparture <= 30 ? '#f97316' : '#25736F' }}>
            {departed ? "Departed" : `${daysUntilDeparture} days away`}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs text-muted-foreground mb-1">Return</p>
          <p className="font-semibold text-sm">Not recorded</p>
          <p className="text-xs text-muted-foreground mt-0.5">See travel dates in Orbit</p>
        </div>
        <div className="rounded-xl border p-3" style={{ background: '#E6F4F1', borderColor: '#B6DDD8' }}>
          <p className="text-xs text-muted-foreground mb-1">Final supplier payment</p>
          <p className="font-semibold text-sm">{(booking as any).finalSupplierPaymentDate ? format(new Date((booking as any).finalSupplierPaymentDate), 'dd MMM yyyy') : 'Not recorded'}</p>
          <p className="text-xs text-muted-foreground mt-0.5">File review handoff</p>
        </div>
        <div className="rounded-xl border bg-card p-3">
          <p className="text-xs text-muted-foreground mb-1">Booking stage</p>
          <p className="font-semibold text-sm" style={{ color: badge.color }}>{badge.label}</p>
          <p className="text-xs text-muted-foreground mt-0.5">{booking.currentStage}</p>
        </div>
      </section>
      <div className="portal-v2-workspace agent-booking-reference-workspace grid items-start gap-6 xl:grid-cols-[minmax(0,1.85fr)_minmax(20rem,1fr)]">
        <main aria-label="Booking operational workspace" className="portal-v2-main min-w-0 space-y-4">
          <section aria-label="Your next step" className="space-y-3 rounded-xl border p-4" style={{ background: '#FFF8E8', borderColor: '#EBD6A6' }}>
            <h2 className="text-sm font-semibold" style={{ color: '#92400e' }}>Your next step</h2>
            {!needsAction && !hasUndocumentedReimbs && (
              <p className="text-sm" style={{ color: '#92400e' }}>
                {isCancelled ? 'This booking is cancelled. Review its messages and request records below.' : isCommissionReady ? 'Check the commission review panel and use the existing claim action when you are ready.' : 'Check your booking details and documents below. Use Booking actions for formal requests and Messages for general queries.'}
              </p>
            )}
      {/* Attention banner */}
      {needsAction && (
        <div className="rounded-xl border-l-4 p-4 flex items-start gap-3"
          style={{ borderLeftColor: '#f97316', background: '#fff7ed' }}>
          <AlertCircle size={18} style={{ color: '#f97316' }} className="flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-sm" style={{ color: '#92400e' }}>Action required on this booking</p>
            <p className="text-xs mt-0.5" style={{ color: '#92400e', opacity: 0.8 }}>
              This booking is in <strong>{booking.currentStage}</strong> status. Please check the messages below for details from the JLT team.
            </p>
          </div>
        </div>
      )}

      {/* Undocumented reimbursements banner */}
      {hasUndocumentedReimbs && !needsAction && (
        <div className="rounded-xl border-l-4 p-4 flex items-start gap-3"
          style={{ borderLeftColor: '#f59e0b', background: '#fffbeb' }}>
          <AlertCircle size={18} style={{ color: '#d97706' }} className="flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="font-semibold text-sm" style={{ color: '#92400e' }}>Documents needed for your reimbursement{itemsMissingDocs.length > 1 ? 's' : ''}</p>
            <p className="text-xs mt-0.5" style={{ color: '#92400e', opacity: 0.85 }}>
              {itemsMissingDocs.length === 1
                ? `Please upload a supporting document for your ${itemsMissingDocs[0].supplierName} reimbursement (£${Number(itemsMissingDocs[0].amount).toFixed(2)}) in the Reimbursements section above.`
                : `${itemsMissingDocs.length} reimbursement items are missing documents. Please upload supporting documents in the Reimbursements section above.`}
            </p>
          </div>
        </div>
      )}

          </section>
<nav aria-label="Booking sections" className="portal-v2-toolbar flex flex-wrap gap-2 text-sm"><a href="#booking-overview" className="rounded-lg border bg-card px-3 py-2 font-medium">Overview</a><a href="#booking-document-records" className="rounded-lg border bg-card px-3 py-2 font-medium">Documents</a><a href="#booking-request-records" className="rounded-lg border bg-card px-3 py-2 font-medium">Requests</a><a href="#booking-messages" className="rounded-lg border bg-card px-3 py-2 font-medium">Messages</a></nav>
          <section id="booking-overview" aria-label="Travel and file overview" className="portal-panel scroll-mt-6 p-4 space-y-3">
            <h2 id="booking-travel-heading" className="text-base font-semibold">Booking details</h2>
<section aria-label="Travel facts" className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-lg border p-3">
          <p className="text-xs text-muted-foreground mb-1"><Calendar size={11} className="inline mr-1" />Departure</p>
          <p className="font-semibold text-sm">{format(new Date(booking.departureDate), "dd MMM yyyy")}</p>
        </div>
        {(booking as any).destination && (
          <div className="rounded-lg p-3 border" style={{ background: '#f9fafb' }}>
            <p className="text-xs text-muted-foreground mb-1">Destination</p>
            <p className="font-semibold text-sm">{(booking as any).destination}</p>
          </div>
        )}

        {(booking as any).passengers != null && (
          <div className="rounded-lg p-3 border" style={{ background: '#f9fafb' }}>
            <p className="text-xs text-muted-foreground mb-1">Passengers (excl. infants)</p>
            <p className="font-semibold text-sm">{(booking as any).passengers}</p>
          </div>
        )}

        {(booking as any).numberOfNights != null && (
          <div className="rounded-lg p-3 border" style={{ background: '#f9fafb' }}>
            <p className="text-xs text-muted-foreground mb-1">Number of Nights</p>
            <p className="font-semibold text-sm">{(booking as any).numberOfNights}</p>
          </div>
        )}


</section>
<section className="rounded-lg border p-3" aria-label="Booking and payment guidance"><h2 className="text-sm font-semibold">Bookings and customer payments</h2><p className="mt-1 text-sm text-muted-foreground">Use Orbit for new or recent bookings and customer payments.</p></section>
      {/* Bank transfers use Orbit; PPS card links retain their PTS reference. */}
      {(booking.crmRef || booking.ptsRef) && (
        <div className="rounded-xl border-l-4 p-4 flex items-start gap-3" style={{ borderLeftColor: '#B6DDD8', background: '#f0fdf4' }}>
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#02E6D2" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 mt-0.5"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
          <div>
            <p className="font-semibold text-sm" style={{ color: '#065f46' }}>Use your Orbit reference for bank transfers</p>
            <p className="text-xs mt-0.5" style={{ color: '#065f46', opacity: 0.85 }}>
              {booking.crmRef?.trim() ? <>Ask your client to use <strong>{booking.crmRef.trim()}</strong> as the bank-transfer payment reference.</> : <>Orbit reference not recorded. Please check with JLT before making a bank transfer; do not use the PTS reference instead.</>}
              <span hidden>{booking.ptsRef && <> For manual PPS card links, continue to use the PTS reference <strong>{booking.ptsRef}</strong> as the Order Description.</>}</span>
            </p>
          </div>
        </div>
      )}
          </section>
          <section aria-label="Recent file activity" className="space-y-4">
            <h2 className="text-base font-semibold">Recent file activity</h2>
      <section id="booking-request-records" aria-label="Reimbursements and request records" className="scroll-mt-6 space-y-5">
      <h2 className="text-base font-semibold">Requests &amp; reimbursements</h2>
      {/* Reimbursements Section — per-item with doc upload — always visible so agents can request reimbursements on any booking */}
      <Card className="portal-panel border-2" style={{ borderColor: booking.currentStage === 'Reimb Docs Missing' ? '#ef4444' : '#B6DDD8' }}>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base font-bold">
              <FileText size={18} style={{ color: '#25736F' }} />
              My Reimbursements
              <span className="ml-auto text-xs font-normal px-2 py-0.5 rounded-full" style={{ background: '#d1fae5', color: '#065f46' }}>
                {reimbItems.length} item{reimbItems.length !== 1 ? 's' : ''}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {booking.currentStage === 'Reimb Docs Missing' && (
              <div className="flex items-start gap-3 p-3 rounded-lg" style={{ background: '#fee2e2' }}>
                <AlertCircle size={18} style={{ color: '#991b1b' }} className="flex-shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold" style={{ color: '#991b1b' }}>Documents required</p>
                  <p className="text-xs mt-0.5" style={{ color: '#7f1d1d' }}>Please upload documents for your reimbursements above. The JLT team is waiting.</p>
                </div>
              </div>
            )}
            {reimbItems.map((item: any) => {
              const statusColors: Record<string, { bg: string; color: string }> = {
                pending:        { bg: '#fef3c7', color: '#92400e' },
                awaiting_agent: { bg: '#ffedd5', color: '#9a3412' },
                scheduled:      { bg: '#dbeafe', color: '#1d4ed8' },
                paid:           { bg: '#d1fae5', color: '#065f46' },
              };
              const sc = statusColors[item.status] ?? statusColors.pending;
              const isExpanded = expandedItemId === item.id;
              const docsMissing = !item.docs || item.docs.length === 0;
              const docCount = item.docs?.length ?? 0;
              const needsMoreDocs = docCount < 2;
              return (
                <div key={item.id} className={`rounded-lg border-2 p-3 space-y-2 ${needsMoreDocs ? 'border-amber-400' : 'border-transparent'}`} style={{ background: needsMoreDocs ? '#fffbeb' : sc.bg + '40' }}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{item.supplierName}</p>
                      <p className="text-xs text-muted-foreground">£{Number(item.amount).toFixed(2)}{item.isLate ? ' · Late submission' : ''}</p>
                      {(item as any).jltCompanyCard && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 mt-0.5">
                          💳 JLT Company Card — funds return to JLT
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {needsMoreDocs && (
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold flex items-center gap-1" style={{ background: '#fef3c7', color: '#92400e' }}>
                          <AlertCircle size={10} /> {docCount === 0 ? 'Docs needed' : `${docCount}/2 docs`}
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-full text-xs font-semibold" style={sc}>{item.status === 'awaiting_agent' ? 'Awaiting agent' : item.status}</span>
                      <button
                        type="button"
                        className={`text-xs flex-shrink-0 underline ${docsMissing ? 'font-semibold' : 'text-muted-foreground hover:text-foreground'}`}
                        style={docsMissing ? { color: '#d97706' } : {}}
                        onClick={() => setExpandedItemId(isExpanded ? null : item.id)}
                      >
                        {isExpanded ? 'Hide' : needsMoreDocs ? 'Upload docs ↑' : 'Docs'}
                      </button>
                    </div>
                  </div>
                  {item.status === 'awaiting_agent' && (
                    <p className="text-xs font-medium" style={{ color: '#9a3412' }}>JLT needs further information before this reimbursement can be processed. Please check your Messages and upload any requested evidence here.</p>
                  )}
                  {(isExpanded || needsMoreDocs) && (
                    <div className="pt-2 border-t space-y-2">
                      {/* Always-visible 2-doc requirement banner */}
                      <div className="flex items-start gap-2 px-2 py-2 rounded-md" style={{ background: '#fef3c7', border: '1px solid #fcd34d' }}>
                        <AlertCircle size={14} className="flex-shrink-0 mt-0.5" style={{ color: '#d97706' }} />
                        <p className="text-xs font-semibold" style={{ color: '#92400e' }}>
                          {docCount === 0
                            ? '2 documents required — e.g. supplier invoice + booking confirmation. Select both at once when uploading.'
                            : docCount === 1
                            ? '1 of 2 documents uploaded. Please upload at least one more (e.g. booking confirmation or bank statement).'
                            : `${docCount} documents uploaded. You can add more if needed.`}
                        </p>
                      </div>
                      {(item.docs ?? []).map((doc: any) => (
                        <div key={doc.id} className="flex items-center gap-2 text-xs">
                          <CheckCircle2 size={12} style={{ color: '#065f46' }} />
                          <a href={resolveDocUrl(doc.fileUrl, doc.fileKey) ?? '#'} target="_blank" rel="noopener noreferrer" className="underline truncate flex-1" style={{ color: '#065f46' }}>{doc.fileName}</a>
                          <span className="text-muted-foreground flex-shrink-0">{format(new Date(doc.createdAt), 'dd MMM')}</span>
                        </div>
                      ))}
                      <label className="block">
                        <input
                          type="file"
                          className="hidden"
                          accept=".pdf,.jpg,.jpeg,.png"
                          multiple
                          onChange={(e) => handleItemDocUpload(e, item.id)}
                          disabled={!canManage || uploadingItemId === item.id}
                        />
                        <Button
                          size="sm"
                          variant={needsMoreDocs ? 'default' : 'outline'}
                          className="w-full gap-1 text-xs"
                          style={needsMoreDocs ? { background: '#f59e0b', color: 'white' } : {}}
                          disabled={!canManage || uploadingItemId === item.id}
                          onClick={(e) => { e.preventDefault(); (e.currentTarget.previousElementSibling as HTMLInputElement)?.click(); }}
                        >
                          {uploadingItemId === item.id ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                          {uploadingItemId === item.id ? 'Uploading...' : needsMoreDocs ? 'Upload Documents (select multiple)' : 'Upload More Documents'}
                        </Button>
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
            {/* JLT Company Card confirmation dialog */}
            <Dialog open={jltCardConfirmIdx !== null} onOpenChange={(open) => { if (!open) setJltCardConfirmIdx(null); }}>
              <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-sm">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <AlertTriangle className="text-amber-500" size={18} />
                    JLT Company Card — Are you sure?
                  </DialogTitle>
                </DialogHeader>
                <div className="text-sm text-muted-foreground space-y-2 py-2">
                  <p>Only select this if the reimbursement was paid using the <strong>JLT company card</strong>.</p>
                  <p>This means the funds will be <strong>retained by JLT</strong> and will <strong>not</strong> be paid back to you.</p>
                </div>
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2 justify-end pt-2">
                  <Button variant="outline" size="sm" onClick={() => setJltCardConfirmIdx(null)}>Cancel</Button>
                  <Button size="sm" className="bg-amber-500 hover:bg-amber-600 text-white" onClick={() => {
                    if (jltCardConfirmIdx !== null) {
                      setAddReimbItems(prev => prev.map((p, i) => i === jltCardConfirmIdx ? { ...p, jltCompanyCard: true } : p));
                    }
                    setJltCardConfirmIdx(null);
                  }}>Yes, JLT Company Card</Button>
                </div>
              </DialogContent>
            </Dialog>

            {/* Request Additional Reimbursement */}
            {!showAddReimb ? (
              <Button
                variant="outline"
                size="sm"
                className="w-full gap-2 text-xs"
                disabled={!canManage}
                onClick={() => { setReimbDisclaimerOpen(true); setReimbDisclaimerAccepted(false); }}
              >
                <Upload size={12} /> Request Additional Reimbursement
              </Button>
            ) : (
              <div className="rounded-lg border-2 p-4 space-y-4" style={{ background: '#f0fdf4', borderColor: '#25736F' }}>
                <div>
                  <p className="text-sm font-bold">Request Additional Reimbursement</p>
                  <p className="text-xs text-muted-foreground mt-0.5">You must attach a supporting document for each item before submitting.</p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-muted-foreground">How many items?</label>
                  <select
                    className="border rounded px-2 py-1 text-xs"
                    value={addReimbCount}
                    onChange={(e) => handleAddReimbCountChange(Number(e.target.value))}
                  >
                    {[1,2,3,4,5].map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
                {addReimbItems.map((item, idx) => (
                  <div key={idx} className="rounded-lg border p-3 space-y-2" style={{ background: 'white' }}>
                    <p className="text-xs font-semibold text-muted-foreground">Item {idx + 1}</p>
                    <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Input
                        placeholder="Supplier name"
                        value={item.supplierName}
                        onChange={(e) => setAddReimbItems(prev => prev.map((p, i) => i === idx ? { ...p, supplierName: e.target.value } : p))}
                        className="text-xs h-8"
                      />
                      <Input
                        placeholder="Amount (£)"
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.amount}
                        onChange={(e) => setAddReimbItems(prev => prev.map((p, i) => i === idx ? { ...p, amount: e.target.value } : p))}
                        className="text-xs h-8"
                      />
                    </div>
                    {/* JLT Company Card toggle */}
                    <button
                      type="button"
                      onClick={() => {
                        if (!item.jltCompanyCard) {
                          setJltCardConfirmIdx(idx);
                        } else {
                          setAddReimbItems(prev => prev.map((p, i) => i === idx ? { ...p, jltCompanyCard: false } : p));
                        }
                      }}
                      className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded border transition-colors ${
                        item.jltCompanyCard
                          ? 'bg-amber-50 border-amber-400 text-amber-700 font-semibold'
                          : 'border-dashed border-gray-300 text-muted-foreground hover:border-amber-400 hover:text-amber-600'
                      }`}
                    >
                      <CreditCard size={13} />
                      {item.jltCompanyCard ? 'JLT Company Card — funds return to JLT' : 'Paid with JLT company card?'}
                    </button>
                    {/* Multi-document upload with 2-doc requirement */}
                    <div className="space-y-1.5">
                      {/* Always-visible requirement banner */}
                      <div className="flex items-start gap-2 px-2 py-2 rounded-md" style={{ background: '#fef3c7', border: '1px solid #fcd34d' }}>
                        <AlertCircle size={13} className="flex-shrink-0 mt-0.5" style={{ color: '#d97706' }} />
                        <p className="text-xs font-semibold" style={{ color: '#92400e' }}>
                          {item.files.length === 0
                            ? 'At least 2 documents required — e.g. supplier invoice + booking confirmation. Select both files at once.'
                            : item.files.length === 1
                            ? `1 of 2 documents selected. Please add at least one more (e.g. booking confirmation).`
                            : `${item.files.length} documents selected ✓`}
                        </p>
                      </div>
                      {/* Selected files list */}
                      {item.files.length > 0 && (
                        <div className="space-y-1">
                          {item.files.map((f, fi) => (
                            <div key={fi} className="flex items-center gap-2 px-2 py-1 rounded text-xs" style={{ background: '#f0fdf4', border: '1px solid #86efac' }}>
                              <CheckCircle2 size={11} style={{ color: '#065f46' }} className="flex-shrink-0" />
                              <span className="flex-1 truncate font-medium" style={{ color: '#065f46' }}>{f.name}</span>
                              <button
                                type="button"
                                className="text-red-400 hover:text-red-600 flex-shrink-0"
                                onClick={() => setAddReimbItems(prev => prev.map((p, i) => i === idx ? { ...p, files: p.files.filter((_, j) => j !== fi) } : p))}
                              >
                                <X size={11} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <input
                        type="file"
                        className="hidden"
                        accept=".pdf,.jpg,.jpeg,.png"
                        multiple
                        ref={el => { addReimbFileRefs.current[idx] = el; }}
                        onChange={(e) => {
                          const newFiles = Array.from(e.target.files ?? []);
                          setAddReimbItems(prev => prev.map((p, i) => i === idx ? { ...p, files: [...p.files, ...newFiles] } : p));
                          if (addReimbFileRefs.current[idx]) addReimbFileRefs.current[idx]!.value = "";
                        }}
                      />
                      <Button
                        size="sm"
                        variant={item.files.length === 0 ? 'default' : 'outline'}
                        className="w-full text-xs h-7 gap-1"
                        style={item.files.length === 0 ? { background: '#f59e0b', color: 'white' } : {}}
                        onClick={() => addReimbFileRefs.current[idx]?.click()}
                      >
                        <Upload size={11} />
                        {item.files.length === 0 ? 'Select Documents (select multiple)' : 'Add More Documents'}
                      </Button>
                    </div>
                  </div>
                ))}
                <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
                  <Button
                    size="sm"
                    className="flex-1 text-xs"
                    onClick={handleSubmitAdditionalReimb}
                    disabled={!canManage || isSubmittingReimb || addReimbItems.some(i => i.files.length === 0)}
                    style={addReimbItems.every(i => i.files.length > 0) ? { background: '#25736F', color: '#FFFFFF' } : {}}
                  >
                    {isSubmittingReimb ? <Loader2 size={12} className="animate-spin mr-1" /> : null}
                    {isSubmittingReimb ? 'Submitting...' : 'Submit Request'}
                  </Button>
                  <Button size="sm" variant="outline" className="text-xs" onClick={() => { setShowAddReimb(false); setAddReimbItems([{ supplierName: '', amount: '', files: [], jltCompanyCard: false }]); setAddReimbCount(1); }}>Cancel</Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      {/* Reimbursement doc submission confirmation banner (legacy) */}
      {(() => {
        const reimbAmendments = amendments.filter((a: any) => a.isReimbursementDoc);
        if (reimbAmendments.length === 0) return null;
        const latest = reimbAmendments[reimbAmendments.length - 1];
        const isActioned = latest?.pipelineStage === 'Actioned';
        return (
          <div className="rounded-xl border-2 p-4 flex items-start gap-3" style={{ borderColor: isActioned ? '#10b981' : '#25736F', background: isActioned ? '#f0fdf4' : '#f0fdfa' }}>
            {isActioned
              ? <CheckCircle2 size={22} style={{ color: '#10b981' }} className="flex-shrink-0 mt-0.5" />
              : <Clock size={22} style={{ color: '#25736F' }} className="flex-shrink-0 mt-0.5" />}
            <div>
              <p className="font-bold text-sm" style={{ color: isActioned ? '#065f46' : '#0f766e' }}>
                {isActioned ? 'Reimbursement processed — thank you!' : 'Documents received — we\'re on it!'}
              </p>
              <p className="text-xs mt-0.5" style={{ color: isActioned ? '#047857' : '#0f766e' }}>
                {isActioned
                  ? 'Your reimbursement has been processed by the JLT team. If you have any questions, please get in touch.'
                  : 'Your reimbursement documents have been received. The JLT team will review them and be in touch if anything else is needed.'}
              </p>
            </div>
          </div>
        );
      })()}

      {/* Amendments & Refunds Status */}
      {(() => {
        const visibleAmendments = amendments.filter((a: any) => !a.isReimbursementDoc);
        return (visibleAmendments.length > 0 || refunds.length > 0) && (
        <div className="grid-cols-1 portal-form-grid grid sm:grid-cols-2 gap-4">
          {/* Amendments */}
          {visibleAmendments.length > 0 && (
            <Card className="portal-panel">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Pencil size={14} style={{ color: '#6366f1' }} />
                  Amendment Requests
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {visibleAmendments.map((a: any) => {
                  const stageColor = a.pipelineStage === "Actioned" ? '#065f46' : a.pipelineStage === "In Progress" ? '#1d4ed8' : '#92400e';
                  const stageBg = a.pipelineStage === "Actioned" ? '#d1fae5' : a.pipelineStage === "In Progress" ? '#dbeafe' : '#fef3c7';
                  return (
                    <div key={a.id} className="rounded-lg border p-3 text-sm" style={{ background: stageBg + '80' }}>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold" style={{ background: stageBg, color: stageColor }}>
                          {a.pipelineStage ?? 'To Do'}
                        </span>
                        <span className="text-xs text-muted-foreground">{format(new Date(a.createdAt), 'dd MMM yyyy')}</span>
                      </div>
                      <p className="text-xs text-foreground line-clamp-2">{a.details}</p>
                      {a.assignedToName && (
                        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                          <User size={10} /> Assigned to {a.assignedToName}
                        </p>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          {/* Refunds */}
          {refunds.length > 0 && (
            <Card className="portal-panel">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <RefreshCw size={14} style={{ color: '#0891b2' }} />
                  Refund Requests
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {refunds.map((r: any) => {
                  const REFUND_STAGES = [
                    { key: 'New Refund Request', label: 'Submitted' },
                    { key: 'Acknowledged by Supplier', label: 'With Supplier' },
                    { key: 'Refund Sent to PTS', label: 'Sent to PTS' },
                    { key: 'Refund Received in JLT', label: 'Received' },
                    { key: 'Refund Processed', label: 'Processed' },
                  ];
                  const REFUND_STAGE_LABELS: Record<string, string> = {
                    'New Refund Request': 'Submitted — awaiting review',
                    'Acknowledged by Supplier': 'Supplier acknowledged — refund in progress',
                    'Refund Sent to PTS': 'Refund sent to PTS',
                    'Refund Received in JLT': 'Refund received — processing payment',
                    'Refund Processed': 'Refund processed — complete',
                  };
                  const currentIdx = REFUND_STAGES.findIndex(s => s.key === r.pipelineStage);
                  const isProcessed = r.pipelineStage === 'Refund Processed';
                  const isInProgress = currentIdx > 0 && !isProcessed;
                  const stageColor = isProcessed ? '#065f46' : isInProgress ? '#1d4ed8' : '#92400e';
                  const stageBg = isProcessed ? '#d1fae5' : isInProgress ? '#dbeafe' : '#fef3c7';
                  return (
                    <div key={r.id} className="rounded-lg border p-3 text-sm space-y-2" style={{ background: stageBg + '40' }}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold" style={{ background: stageBg, color: stageColor }}>
                          {REFUND_STAGE_LABELS[r.pipelineStage] ?? r.pipelineStage ?? 'Submitted'}
                        </span>
                        <span className="text-xs text-muted-foreground">{format(new Date(r.createdAt), 'dd MMM yyyy')}</span>
                      </div>
                      {/* Progress steps */}
                      <div className="flex items-center gap-0 mt-1">
                        {REFUND_STAGES.map((step, idx) => {
                          const done = idx <= currentIdx;
                          const isLast = idx === REFUND_STAGES.length - 1;
                          return (
                            <div key={step.key} className="flex items-center flex-1 min-w-0">
                              <div className="flex flex-col items-center gap-0.5 flex-shrink-0">
                                <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center`}
                                  style={{ background: done ? '#25736F' : 'transparent', borderColor: done ? '#25736F' : '#d1d5db' }}>
                                  {done && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                                </div>
                                <span className="text-[9px] text-center leading-tight max-w-[40px] text-muted-foreground">{step.label}</span>
                              </div>
                              {!isLast && <div className="flex-1 h-0.5 mb-3 mx-0.5" style={{ background: done && idx < currentIdx ? '#25736F' : '#e5e7eb' }} />}
                            </div>
                          );
                        })}
                      </div>
                      <p className="text-xs text-muted-foreground capitalize">{r.refundType} refund</p>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </div>
        );
      })()}

      </section>
      <section id="booking-messages" aria-label="Messages with JLT" className="scroll-mt-6 space-y-3">
      {/* Messages */}
      <Card className="portal-panel">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold">Messages with JLT Team</CardTitle>
          <p className="text-xs text-muted-foreground">All messages are visible to both you and the JLT team</p>
          <div className="mt-2 px-3 py-2 rounded-md text-xs flex items-start gap-2" style={{ background: '#fff7ed', border: '1px solid #fed7aa', color: '#92400e' }}>
            <span className="font-bold flex-shrink-0">⚠</span>
            <span>This chat is for general queries only. To request an amendment, refund, or cancellation, please use the <strong>Actions</strong> section — do not submit these requests via this message box.</span>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-3 max-h-80 overflow-y-auto pr-1">
            {sharedNotes.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-sm text-muted-foreground">No messages yet.</p>
                <p className="text-xs text-muted-foreground mt-1">Start the conversation with the JLT team below.</p>
              </div>
            ) : (
              sharedNotes.map((note: any) => {
                const isSystem = note.content?.startsWith('[System]');
                const isMe = note.authorId === user?.id;
                const isAdmin = note.authorRole === 'admin' || note.authorRole === 'super_admin';

                if (isSystem) {
                  return (
                    <div key={note.id} className="flex justify-center">
                      <div className="flex items-center gap-2 px-3 py-1.5 rounded-full text-xs"
                        style={{ background: '#f0f9ff', color: '#0369a1', border: '1px solid #bae6fd' }}>
                        <span className="font-semibold uppercase tracking-wide text-[10px]">System</span>
                        <span>{note.content.replace('[System] ', '')}</span>
                        <span className="opacity-50">{format(new Date(note.createdAt), 'dd MMM, HH:mm')}</span>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={note.id} className={`flex ${isMe ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm ${isMe ? 'rounded-br-sm' : 'rounded-bl-sm'}`}
                      style={{
                        background: isMe ? '#B6DDD8' : isAdmin ? '#ede9fe' : '#f3f4f6',
                        color: '#414141',
                        border: isAdmin ? '1px solid #c4b5fd' : 'none',
                      }}>
                      <p className="font-semibold text-[10px] mb-1 flex items-center gap-1.5" style={{ opacity: 0.75 }}>
                        {isAdmin && <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide" style={{ background: '#7c3aed', color: 'white' }}>JLT Team</span>}
                        {note.authorName}
                      </p>
                      <NoteContent content={note.content} textColor={isMe ? "#414141" : "#02E6D2"} />
                      <p className="text-xs opacity-50 mt-1 text-right">
                        {format(new Date(note.createdAt), 'dd MMM, HH:mm')}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="space-y-2 pt-2 border-t">
            <div className="px-3 py-2 rounded-md text-xs flex items-start gap-2" style={{ background: '#fff7ed', border: '1px solid #fed7aa', color: '#92400e' }}>
              <span className="font-bold flex-shrink-0">📎</span>
              <span>You can attach documents here for general queries (e.g. supplier invoices requested by JLT). <strong>Reimbursement documents must be submitted via the Reimbursements section above — not here.</strong></span>
            </div>
            {messageAttachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-1">
                {messageAttachments.map((f, i) => (
                  <div key={i} className="flex items-center gap-1 px-2 py-1 rounded-full text-xs" style={{ background: '#f0fdf4', border: '1px solid #86efac', color: '#166534' }}>
                    <FileText size={10} />
                    <span className="max-w-[120px] truncate">{f.name}</span>
                    <button onClick={() => setMessageAttachments(prev => prev.filter((_, j) => j !== i))} className="ml-0.5 hover:text-red-500">
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2">
              <input
                ref={messageFileRef}
                type="file"
                className="hidden"
                multiple
                accept=".pdf,.jpg,.jpeg,.png"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  setMessageAttachments(prev => [...prev, ...files]);
                  e.target.value = "";
                }}
              />
              <Button
                size="icon"
                variant="outline"
                className="self-end shrink-0 h-9 w-9"
                disabled={!canManage}
                onClick={() => messageFileRef.current?.click()}
                title="Attach a file"
              >
                <Paperclip size={14} />
              </Button>
              <Textarea
                disabled={!canManage}
                placeholder={canManage ? "Type a message to the JLT team..." : "Booking management is disabled — messages are read-only."}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                className="min-h-[60px] resize-none text-sm"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSendNote();
                  }
                }}
              />
              <Button
                aria-label="Send message"
                onClick={handleSendNote}
                disabled={!canManage || isSendingNote || (!noteContent.trim() && messageAttachments.length === 0)}
                style={{ background: '#25736F', color: '#FFFFFF' }}
                className="self-end"
              >
                {isSendingNote ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      </section>
      <section id="booking-document-records" aria-label="Booking documents" className="scroll-mt-6">
      {/* Booking Documents Section */}
      <BookingDocumentsSection bookingId={bookingId} />
      </section>

      {/* Flight Requests Section */}
      <FlightRequestsSection bookingId={bookingId} />

          </section>
        </main>
<aside aria-label="Booking actions and commission" className="portal-v2-rail min-w-0 space-y-4">
<section aria-label="Value and commission" className="portal-panel p-4 space-y-3" style={{ background: '#E6F4F1', borderColor: '#B6DDD8' }}>
<h2 className="text-base font-semibold">Commission review</h2>
        <div className="rounded-lg border p-3" style={{ background: '#F4FAF9', borderColor: '#B6DDD8' }}>
          <p className="text-xs text-muted-foreground">Final supplier payment date</p>
          <p className="mt-1 text-lg font-semibold">{(booking as any).finalSupplierPaymentDate ? format(new Date((booking as any).finalSupplierPaymentDate), 'dd MMM yyyy') : 'Not recorded'}</p>
          <p className="mt-1 text-xs font-medium">File status: {badge.label}</p>
          <p className="mt-2 text-xs text-muted-foreground">JLT reviews the file before commissions become claimable. This is not a commission payment date.</p>
        </div>

        {/* Gross Selling Price + Commission card */}
        <div className="rounded-xl p-3 border" style={{ background: (booking as any).grossCost ? '#ecfdf5' : '#fffbeb' }}>
          <p className="text-xs text-muted-foreground mb-2 flex items-center justify-between gap-1">
            <span className="flex items-center gap-1"><TrendingUp size={11} /> Gross Selling Price &amp; Commission</span>
            {canManage && !editingGrossData && !(booking as any).grossCostLockedAt && (
              <button
                disabled={!canManage}
                onClick={() => {
                  setGrossCostInput((booking as any).grossCost ? String(Number((booking as any).grossCost)) : "");
                  setGrossCommissionInput(booking.expectedCommission ? String(Number(booking.expectedCommission)) : "");
                  setEditingGrossData(true);
                }}
                className="text-[10px] underline opacity-60 hover:opacity-100"
              >
                {(booking as any).grossCost ? "Edit" : "Add"}
              </button>
            )}
            {(booking as any).grossCostLockedAt && (
              <span className="text-[10px] text-muted-foreground flex items-center gap-0.5">
                <svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                Locked — contact admin to change
              </span>
            )}
          </p>
          {editingGrossData ? (
            <div className="space-y-2">
              <div className="portal-action-row flex flex-col items-start gap-2 sm:flex-row sm:items-center">
                <span className="text-xs text-muted-foreground sm:w-44">Gross selling price (£)</span>
                <span className="text-sm font-medium">£</span>
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={grossCostInput}
                  onChange={(e) => setGrossCostInput(e.target.value)}
                  className="h-7 text-sm px-2 py-0 w-28"
                  placeholder="e.g. 2800.00"
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground w-44">Your commission (£)</span>
                <span className="text-sm font-medium">£</span>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={grossCommissionInput}
                  onChange={(e) => setGrossCommissionInput(e.target.value)}
                  className="h-7 text-sm px-2 py-0 w-28"
                  placeholder="e.g. 168.00"
                  autoFocus
                />
              </div>
              {grossCostInput && grossCommissionInput && !isNaN(parseFloat(grossCostInput)) && !isNaN(parseFloat(grossCommissionInput)) && parseFloat(grossCostInput) > 0 && (
                <p className="text-[10px] text-muted-foreground">
                  Margin: {((parseFloat(grossCommissionInput) / parseFloat(grossCostInput)) * 100).toFixed(2)}%
                </p>
              )}
              <div className="flex items-center gap-1 pt-1">
                <button onClick={handleSaveGrossData} disabled={!canManage || updateGrossData.isPending} className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-[10px] font-medium">
                  {updateGrossData.isPending ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />} Save
                </button>
                <button onClick={() => setEditingGrossData(false)} className="flex items-center gap-1 px-2 py-1 rounded hover:bg-red-50 text-red-600 text-[10px]">
                  <X size={10} /> Cancel
                </button>
              </div>
              <p className="text-[10px] text-amber-700 bg-amber-50 rounded p-2 mt-1">
                Once saved, this cannot be edited without contacting an admin. Please double-check your figures.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              {(booking as any).grossCost ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Gross selling price</span>
                    <span className="font-semibold text-sm" style={{ color: '#065f46' }}>£{Number((booking as any).grossCost).toFixed(2)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Commission</span>
                    <span className="font-semibold text-sm" style={{ color: '#065f46' }}>
                      {booking.expectedCommission ? `£${Number(booking.expectedCommission).toFixed(2)}` : '—'}
                    </span>
                  </div>
                  {(booking as any).orbitMarginPct != null && (
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">Margin</span>
                      <span className="font-semibold text-sm" style={{ color: Number((booking as any).orbitMarginPct) >= 6 ? '#065f46' : '#991b1b' }}>
                        {Number((booking as any).orbitMarginPct).toFixed(2)}%
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs font-normal" style={{ color: '#92400e' }}>Tap "Add" to enter your gross selling price and commission — used for your margin report.</p>
              )}
            </div>
          )}
        </div>

        <p className="text-xs text-muted-foreground">The final supplier payment date is sent for admin review. It does not automatically claim commission or trigger a payout.</p>
      {/* Commission ready banner */}
      {!isBusinessStaff && isCommissionReady && (
        <div className="min-w-0 flex-wrap rounded-xl border-l-4 p-4 flex items-center gap-3"
          style={{ borderLeftColor: '#25736F', background: '#ecfdf5' }}>
          <Sparkles size={18} style={{ color: '#25736F' }} className="min-w-0 flex-wrap flex-shrink-0" />
          <div className="flex-1">
            <p className="font-semibold text-sm" style={{ color: '#065f46' }}>Your commission is ready to claim!</p>
            <p className="text-xs mt-0.5 opacity-70" style={{ color: '#065f46' }}>Head to My Commissions to submit your claim.</p>
          </div>
          <Link href="/commissions">
            <Button size="sm" style={{ background: '#25736F', color: '#FFFFFF' }} className="flex-shrink-0">
              Claim Now
            </Button>
          </Link>
        </div>
      )}


      {/* Pipeline progress */}
      {!isCancelled && (
        <Card className="portal-panel">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">Booking Progress</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {PIPELINE_STEPS.map((step, idx) => {
                const isCompleted = idx < pipelineStep;
                const isCurrent = idx === pipelineStep;
                const isLast = idx === PIPELINE_STEPS.length - 1;
                return (
                  <div key={step.stage} className="flex items-center gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center border-2 transition-all ${
                        isCompleted ? "border-[#B6DDD8]" : isCurrent ? "border-[#B6DDD8]" : "border-muted"
                      }`}
                        style={{
                          background: isCompleted ? '#25736F' : isCurrent ? '#B6DDD8' : 'transparent',
                        }}>
                        {isCompleted ? (
                          <CheckCircle2 size={14} style={{ color: 'white' }} />
                        ) : isCurrent ? (
                          <div className="w-2.5 h-2.5 rounded-full" style={{ background: '#414141' }} />
                        ) : (
                          <Circle size={14} className="text-muted-foreground" />
                        )}
                      </div>
                      <span className={`text-xs leading-tight ${
                        isCurrent ? "font-semibold" : "text-muted-foreground"
                      }`}>
                        {step.label}
                      </span>
                    </div>
                    {!isLast && (
                      <div className="hidden flex-1 h-0.5 mx-1 mb-4"
                        style={{ background: isCompleted ? '#25736F' : '#e5e7eb' }} />
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}


      {/* Commission Pre-Authorisation Toggle */}
      {!isBusinessStaff && booking.expectedCommission && !['Commission Claimed', 'Commission Due for Payment', 'Commission Paid', 'Cancelled'].includes(booking.currentStage) && (
        <div
          className="rounded-xl border p-4 flex items-start gap-3"
          style={{
            background: (booking as any).commissionPreAuthorised ? '#ecfdf5' : '#fffbeb',
            borderColor: (booking as any).commissionPreAuthorised ? '#6ee7b7' : '#fcd34d',
          }}
        >
          <Zap
            size={18}
            className="shrink-0 mt-0.5"
            style={{ color: (booking as any).commissionPreAuthorised ? '#065f46' : '#92400e' }}
          />
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm" style={{ color: (booking as any).commissionPreAuthorised ? '#065f46' : '#92400e' }}>
              Commission Pre-Authorisation
            </p>
            <p className="text-xs mt-0.5 opacity-80" style={{ color: (booking as any).commissionPreAuthorised ? '#065f46' : '#92400e' }}>
              {(booking as any).commissionPreAuthorised
                ? "Pre-authorisation is ON. JLT will automatically process your commission claim as soon as your file is ready — you don't need to do anything."
                : "Turn on pre-authorisation and JLT will automatically process your commission claim as soon as your file is ready. No manual claim needed."}
            </p>
          </div>
          <button
            onClick={() =>
              togglePreAuth.mutate({
                bookingId: booking.id,
                preAuthorised: !(booking as any).commissionPreAuthorised,
              })
            }
            disabled={togglePreAuth.isPending}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none disabled:opacity-50 ${
              (booking as any).commissionPreAuthorised ? 'bg-emerald-500' : 'bg-gray-300'
            }`}
            role="switch"
            aria-checked={(booking as any).commissionPreAuthorised}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                (booking as any).commissionPreAuthorised ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      )}


</section>
      {/* Actions */}
      {canManage && (!isCancelled || true) && (
        <Card className="portal-panel" style={{ border: '2px solid #B6DDD8', background: '#E6F4F1' }}>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-bold flex items-center gap-2" style={{ color: '#0d7a6b' }}>
              <span style={{ background: '#B6DDD8', color: '#0d7a6b', borderRadius: '6px', padding: '2px 8px', fontSize: '11px', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' }}>Actions</span>
              Booking actions
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">Use the buttons below to submit formal requests. Do not send amendment or cancellation requests via the messages box.</p>
          </CardHeader>
          <CardContent className="min-w-0 flex flex-col items-stretch gap-2">
            {!isCancelled && (
              <Button size="sm" variant="outline" style={{ fontWeight: 600 }} onClick={() => setFlightFormOpen(true)}>
                <Plane className="h-3.5 w-3.5 mr-1.5" />
                Flight Ticketing / Cancellation
              </Button>
            )}
            {!isCancelled && (
              <Link href={`/bookings/${bookingId}/amend`}>
                <Button size="sm" style={{ background: '#25736F', color: '#FFFFFF', fontWeight: 600 }}>Request Amendment</Button>
              </Link>
            )}
            <Link href={`/bookings/${bookingId}/refund`}>
              <Button size="sm" variant="outline" style={{ fontWeight: 600 }}>Request Refund</Button>
            </Link>
            {!isCancelled && (
              <Link href={`/bookings/${bookingId}/cancel`}>
                <Button size="sm" variant="outline" className="text-destructive border-destructive hover:bg-destructive/10" style={{ fontWeight: 600 }}>
                  Cancel Booking
                </Button>
              </Link>
            )}
          </CardContent>
        </Card>
      )}

      {user?.role === "agent" && booking.agentId === user.id && !booking.isPersonalBooking && <BusinessStaffOwnerPanel bookingId={bookingId} />}

      {/* Friends & Family Voucher Toggle */}
      {!(booking as any).fnfVoucherUsed && !['Cancelled'].includes(booking.currentStage) && (
        <div className="rounded-xl border p-4 flex items-start gap-3" style={{ background: '#fdf2f8', borderColor: '#f9a8d4' }}>
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="#db2777" stroke="#db2777" strokeWidth="0" className="shrink-0 mt-0.5"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm" style={{ color: '#9d174d' }}>Friends &amp; Family Voucher</p>
            <p className="text-xs mt-0.5 opacity-80" style={{ color: '#9d174d' }}>
              Apply a Friends &amp; Family voucher to this booking. This allows you to sell at NET rate (PTS fees still apply) and bypasses the 6% margin threshold. Once applied, only an admin can remove it.
            </p>
          </div>
          <button
            onClick={() => {
              if (window.confirm("Apply a Friends & Family voucher to this booking? Once applied, only an admin can remove it.")) {
                applyFnfVoucher.mutate({ bookingId: booking.id });
              }
            }}
            disabled={!canManage || applyFnfVoucher.isPending}
            className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
            style={{ background: '#db2777', color: '#fff' }}
          >
            {applyFnfVoucher.isPending ? "Applying..." : "Apply Voucher"}
          </button>
        </div>
      )}
      {(booking as any).fnfVoucherUsed && (
        <div className="rounded-xl border p-4 flex items-center gap-3" style={{ background: '#fdf2f8', borderColor: '#f9a8d4' }}>
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="#db2777" stroke="#db2777" strokeWidth="0" className="shrink-0"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-sm" style={{ color: '#9d174d' }}>Friends &amp; Family Voucher Applied</p>
            <p className="text-xs mt-0.5 opacity-80" style={{ color: '#9d174d' }}>A voucher is active on this booking — NET rate selling is permitted. To remove, contact an admin.</p>
          </div>
          <span className="text-xs font-semibold px-2 py-1 rounded-full" style={{ background: '#fce7f3', color: '#9d174d' }}>Active</span>
        </div>
      )}

      {/* Retained legacy handlers; customer payments are managed in Orbit. */}
      <div hidden className="hidden"><AgentPaymentsCard bookingId={bookingId} booking={booking} /></div>



</aside>
      </div>

      {/* Flight Request Form Dialog */}
      {canManage && booking && (
        <FlightRequestForm
          open={flightFormOpen}
          onOpenChange={setFlightFormOpen}
          bookingId={bookingId}
          clientName={booking.clientName}
        />
      )}
    </div>
  );
}

function FlightRequestsSection({ bookingId }: { bookingId: number }) {
  const { data: requests, isLoading } = trpc.flightRequests.byBooking.useQuery(
    { bookingId },
    { staleTime: 0 }
  );

  if (isLoading || !requests || requests.length === 0) return null;

  const statusBadge = (status: string) => {
    const map: Record<string, { label: string; color: string; bg: string }> = {
      pending:   { label: "Pending",   color: "#92400e", bg: "#fef3c7" },
      ticketed:  { label: "Ticketed",  color: "#065f46", bg: "#d1fae5" },
      cancelled: { label: "Cancelled", color: "#991b1b", bg: "#fee2e2" },
      query:     { label: "Query",     color: "#1e40af", bg: "#dbeafe" },
    };
    const s = map[status] ?? { label: status, color: "#414141", bg: "#f3f4f6" };
    return (
      <span style={{ background: s.bg, color: s.color, borderRadius: "4px", padding: "2px 8px", fontSize: "11px", fontWeight: 700, textTransform: "uppercase" }}>
        {s.label}
      </span>
    );
  };

  const typeLabel = (t: string) =>
    t === "both" ? "Ticketing & Cancellation" : t.charAt(0).toUpperCase() + t.slice(1);

  return (
    <Card className="portal-panel">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Plane className="h-4 w-4 text-primary" />
          Flight Requests
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {requests.map((r) => (
          <div key={r.id} className="rounded-md border p-3 text-sm space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{typeLabel(r.requestType)} — {r.supplier}</span>
              {statusBadge(r.status)}
            </div>
            <div className="text-muted-foreground text-xs flex flex-wrap gap-x-4 gap-y-0.5">
              <span>PNR: <strong className="text-foreground">{r.pnr}</strong></span>
              <span>Departure: <strong className="text-foreground">{format(new Date(r.departureDate), "dd MMM yyyy")}</strong></span>
              <span>Deadline: <strong className="text-foreground">{format(new Date(r.ticketingDeadline), "dd MMM yyyy")}</strong></span>
              <span>Submitted: {format(new Date(r.createdAt), "dd MMM yyyy")}</span>
            </div>
            {r.status === "query" && r.queryMessage && (
              <div className="mt-1.5 rounded bg-blue-50 border border-blue-200 px-3 py-2 text-xs text-blue-800">
                <strong>Query from JLT:</strong> {r.queryMessage}
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

// ─── Booking Documents Section ────────────────────────────────────────────────
const ALLOWED_UPLOAD_TYPES = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'];
const ALLOWED_UPLOAD_EXTS = ['.pdf', '.jpg', '.jpeg', '.png'];
const isAllowedUpload = (f: File) => ALLOWED_UPLOAD_TYPES.includes(f.type) || ALLOWED_UPLOAD_EXTS.includes('.' + f.name.split('.').pop()?.toLowerCase());

function BookingDocumentsSection({ bookingId }: { bookingId: number }) {
  const { canManage } = useBusinessStaffBookingAccess();
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const { data: docs = [], isLoading } = trpc.bookingDocs.list.useQuery({ bookingId }, { staleTime: 0 });

  const [uploading, setUploading] = useState(false);
  const [docType, setDocType] = useState<'invoice' | 'atol' | 'other'>('invoice');
  const [displayName, setDisplayName] = useState('');
  const [showForm, setShowForm] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const uploadMutation = trpc.bookingDocs.upload.useMutation({
    onSuccess: () => {
      toast.success('Document uploaded');
      utils.bookingDocs.list.invalidate({ bookingId });
      setShowForm(false);
      setDisplayName('');
      setDocType('invoice');
      if (fileRef.current) fileRef.current.value = '';
    },
    onError: (e) => toast.error(e.message || 'Upload failed'),
  });

  const handleUpload = async () => {
    if (!canManage) { toast.error("Booking management is not enabled for this staff account."); return; }
    const file = fileRef.current?.files?.[0];
    if (!file) { toast.error('Please select a file'); return; }
    if (!isAllowedUpload(file)) { toast.error('Only PDF, JPG, or PNG files are allowed'); return; }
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
          <Button size="sm" variant="outline" disabled={!canManage} onClick={() => setShowForm((v) => !v)}>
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
                    if (!displayName || displayName === 'Invoice' || displayName === 'ATOL Certificate' || displayName === 'Other') {
                      setDisplayName(t === 'invoice' ? 'Invoice' : t === 'atol' ? 'ATOL Certificate' : '');
                    }
                  }}
                >
                  <option value="invoice">Invoice</option>
                  <option value="atol">ATOL Certificate</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Document name</Label>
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
              <Button size="sm" onClick={handleUpload} disabled={!canManage || uploading || uploadMutation.isPending}>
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
            {docs.map((doc: any) => (
              <div key={doc.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-sm">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                  <div className="min-w-0">
                    <p className="font-medium truncate">{doc.displayName}</p>
                    <p className="text-xs text-muted-foreground">
                      Uploaded by {doc.uploadedByName ?? 'Unknown'} · {format(new Date(doc.createdAt), 'dd MMM yyyy')}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span style={{ ...docTypeBadgeStyle(doc.docType), borderRadius: '4px', padding: '2px 8px', fontSize: '11px', fontWeight: 700 }}>
                    {docTypeLabel(doc.docType)}
                  </span>
                  <a href={resolveDocUrl(doc.fileUrl, doc.fileKey) ?? '#'} target="_blank" rel="noopener noreferrer">
                    <Button size="sm" variant="ghost" className="h-7 w-7 p-0">
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
import { Checkbox } from "@/components/ui/checkbox";
