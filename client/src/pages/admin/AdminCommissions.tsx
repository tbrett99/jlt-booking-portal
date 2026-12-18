import { Fragment, useState, useMemo, useEffect, useRef } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { format } from "date-fns";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Loader2, Banknote, CheckCircle, Clock, Trash2, Download, FileSpreadsheet, CheckCheck, AlertCircle, XCircle, CheckCircle2, TrendingDown, AlertTriangle, Search, Send, X, ExternalLink } from "lucide-react";
import CopyableRef from "@/components/CopyableRef";
import { useLocation } from "wouter";
import { getPage, getSelectableCommissionRows, sortRowsByDate } from "@/lib/commission-list-utils";
import { formatAgentReadyDate, getLondonToday, matchesAgentReadyDeparture, sortAgentReadyRows, type AgentReadyDepartureFilter, type AgentReadySort } from "@/lib/agent-ready-list-utils";
import { AgentReadyActionsDialog, type AgentReadyActionTarget } from "@/components/AgentReadyActionsDialog";

type OrbitFinancialSnapshot = {
  currency: "GBP";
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

type ClaimRow = {
  id: number;
  bookingId: number;
  agentId: number;
  agentName: string;
  agentEmail: string;
  agentPortalStatus?: string | null;
  inContract?: boolean;
  inContractHold?: boolean;
  membershipArrearsHold?: boolean;
  membershipFailureCount?: number;
  membershipLastFailedAt?: Date | string | null;
  status: string;
  claimedAt: Date | string;
  paidAt: Date | string | null;
  paidByName: string | null;
  agentPaymentReceivedAt?: Date | string | null;
  agentPaymentReceivedByName?: string | null;
  bookingType?: string | null;
  vatAmount?: string | number | null;
  bookingCompleteConfirmed?: boolean;
  bookingCompleteConfirmedAt?: Date | string | null;
  hasKeyTransferSupplier?: boolean;
  keyTransferSupplierDeclaredAt?: Date | string | null;
  bankAccountName?: string | null;
  bankSortCode?: string | null;
  bankAccountNumber?: string | null;
  hasOutstandingRefund?: boolean;
  hasOutstandingAmendment?: boolean;
  hasOutstandingReimbursement?: boolean;
  topUpAmountPence?: number | null;
  topUpNote?: string | null;
  topUpRequestedAt?: Date | string | null;
  topUpNotifiedAt?: Date | string | null;
  booking: {
    clientName: string;
    departureDate: Date | string | null;
    expectedCommission: number | null;
    ptsRef?: string | null;
    topdogRef?: string | null;
    orbitFinancialSnapshot?: OrbitFinancialSnapshot | null;
  } | null;
};

type VatPreviewRow = {
  ref: string;
  csvClient: string;
  vat: number;
  status: "matched" | "no_booking" | "no_claim";
  claimId: number | null;
  claimStatus: string | null;
  currentVat: number | null;
  bookingClient: string | null;
};

type AgentReadyUnclaimedRow = {
  id: number;
  agentId: number;
  agentName: string;
  agentEmail: string;
  clientName: string;
  ptsRef?: string | null;
  topdogRef?: string | null;
  departureDate: Date | string | null;
  finalSupplierPaymentDate: Date | string | null;
  expectedCommission: number | string | null;
  commissionVat?: number | string | null;
  agentPortalStatus?: string | null;
  agentCanReceiveReminder: boolean;
};

// Parse CSV text into array of objects keyed by header
function parseCsvToObjects(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  const results: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",");
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => { row[h] = (cols[idx] ?? "").trim(); });
    const ref = row["Booking Ref"] ?? row["Booking Reference"] ?? "";
    if (!ref) continue;
    results.push(row);
  }
  return results;
}

function formatDate(d: Date | string | null | undefined) {
  if (!d) return "—";
  return format(new Date(d), "dd/MM/yyyy");
}

function formatGbp(value: number | string | null | undefined) {
  if (value === null || value === undefined) return "—";
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return "—";
  return `£${parsed.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function normaliseCommissionSearch(value: unknown) {
  return String(value ?? "").trim().toLocaleLowerCase();
}

function claimMatchesCommissionSearch(claim: ClaimRow, query: string) {
  const normalisedQuery = normaliseCommissionSearch(query);
  if (!normalisedQuery) return true;

  return [
    claim.booking?.clientName,
    claim.agentName,
    claim.agentEmail,
    claim.booking?.ptsRef,
    claim.booking?.topdogRef,
    claim.bookingId,
  ].some((value) => normaliseCommissionSearch(value).includes(normalisedQuery));
}

function agentReadyMatchesCommissionSearch(booking: AgentReadyUnclaimedRow, query: string) {
  const normalisedQuery = normaliseCommissionSearch(query);
  if (!normalisedQuery) return true;
  return [
    booking.clientName,
    booking.agentName,
    booking.agentEmail,
    booking.ptsRef,
    booking.topdogRef,
    booking.id,
  ].some((value) => normaliseCommissionSearch(value).includes(normalisedQuery));
}

function AgentCell({ claim }: { claim: Pick<ClaimRow, "agentName" | "agentEmail"> }) {
  return (
    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
      <p className="font-medium" title={claim.agentName}>{claim.agentName}</p>
      <p className="text-xs text-muted-foreground" title={claim.agentEmail}>{claim.agentEmail}</p>
    </div>
  );
}

function OrbitFinancialSummary({ snapshot }: { snapshot?: OrbitFinancialSnapshot | null }) {
  if (!snapshot) {
    return <span className="text-xs text-muted-foreground">Awaiting financial snapshot</span>;
  }

  if (snapshot.netCostStatus === "unavailable") {
    return <span className="text-xs text-muted-foreground">Financial snapshot unavailable</span>;
  }

  if (snapshot.netCostStatus === "incomplete") {
    const productLabel = snapshot.missingNetCostProducts === 1 ? "product" : "products";
    return (
      <div className="min-w-52 space-y-1 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950">
        <p className="font-semibold">Net cost incomplete — {snapshot.missingNetCostProducts} active {productLabel} missing</p>
        <p>Subtotal: <strong>{formatGbp(snapshot.netCostSubtotal)}</strong></p>
        <p className="leading-snug">Do not use this as the full PTS comparison figure.</p>
        <p className="pt-0.5 text-[10px] text-amber-800">Orbit updated {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")}</p>
      </div>
    );
  }

  return (
    <div className="min-w-52 space-y-1 text-xs leading-snug">
      <p><span className="text-muted-foreground">Gross booking:</span> <strong>{formatGbp(snapshot.grossBookingValue)}</strong></p>
      <p><span className="text-muted-foreground">Orbit total net:</span> <strong>{formatGbp(snapshot.totalNetCost)}</strong></p>
      <p><span className="text-muted-foreground">Margin:</span> <strong>{formatGbp(snapshot.grossMargin)} · {snapshot.marginPct === null ? "—" : `${Number(snapshot.marginPct).toFixed(2)}%`}</strong></p>
      <p><span className="text-muted-foreground">Orbit expected:</span> <strong>{formatGbp(snapshot.expectedCommission)}</strong></p>
      <p className="pt-0.5 text-[10px] text-muted-foreground">Orbit updated {format(new Date(snapshot.financialSnapshotAt), "dd MMM yyyy, HH:mm")}</p>
      <p className="text-[10px] text-muted-foreground">Compare the complete net total to PTS manually.</p>
    </div>
  );
}

// Financial uncertainty must remain visible even when secondary details are closed.
function OrbitFinancialWarning({ snapshot }: { snapshot?: OrbitFinancialSnapshot | null }) {
  if (!snapshot || snapshot.netCostStatus === "unavailable") {
    return <p className="mt-2 text-xs text-muted-foreground">{snapshot ? "Financial snapshot unavailable" : "Awaiting financial snapshot"}</p>;
  }
  if (snapshot.netCostStatus !== "incomplete") return null;
  return (
    <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950">
      <p className="font-semibold">Net cost incomplete — {snapshot.missingNetCostProducts} active {snapshot.missingNetCostProducts === 1 ? "product" : "products"} missing</p>
      <p>Do not use this as the full PTS comparison figure.</p>
    </div>
  );
}

// ─── ClaimTable defined at MODULE SCOPE so React never remounts it on vatEditing state changes ───
type ClaimTableProps = {
  rows: ClaimRow[];
  showSelect?: boolean;
  selectedIds: Set<number>;
  vatEditing: Record<number, string>;
  setVatEditing: React.Dispatch<React.SetStateAction<Record<number, string>>>;
  toggleSelectAll: (rows: ClaimRow[]) => void;
  toggleSelect: (id: number) => void;
  handleVatBlur: (claimId: number) => void;
  markPaidMutation: { mutate: (args: { claimIds: number[] }) => void; isPending: boolean };
  setDeleteTarget: (c: ClaimRow | null) => void;
  navigate: (to: string) => void;
};

function ClaimTable({
  rows, showSelect,
  selectedIds, vatEditing, setVatEditing,
  toggleSelectAll, toggleSelect, handleVatBlur,
  markPaidMutation, setDeleteTarget, navigate,
}: ClaimTableProps) {
  const selectableRows = getSelectableCommissionRows(rows);
  return (
    <div className="portal-table-scroll overflow-x-auto">
      <table aria-label="Commission claims" className="commission-claims-table w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            {showSelect && (
              <th scope="col" className="py-3 px-2 text-left w-10">
                <Checkbox
                  checked={selectableRows.length > 0 && selectableRows.every((r) => selectedIds.has(r.id))}
                  onCheckedChange={() => toggleSelectAll(rows)}
                  disabled={selectableRows.length === 0}
                  aria-label="Select all commission claims that are not held In Contract"
                />
              </th>
            )}
            <th scope="col" className="py-3 px-3 text-left font-medium w-[23%]">Client / PTS Ref</th>
            <th scope="col" className="py-3 px-3 text-left font-medium w-[18%]">Agent</th>
            <th scope="col" className="py-3 px-3 text-left font-medium w-[12%]">Departure</th>
            <th scope="col" className="py-3 px-3 text-left font-medium w-[19%]">Expected Comm. / VAT</th>
            <th scope="col" className="py-3 px-3 text-left font-medium w-[13%]">Status</th>
            <th scope="col" className="py-3 px-3 text-left font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={showSelect ? 7 : 6} className="py-12 text-center text-muted-foreground">
                No records found.
              </td>
            </tr>
          ) : (
            rows.map((c) => (
              <Fragment key={c.id}>
              <tr data-claim-id={c.id} className="commission-claim-primary align-top hover:bg-accent/20 transition-colors">
                {showSelect && (
                  <td data-label="Select" className="py-3 px-2">
                    <Checkbox
                      checked={selectedIds.has(c.id)}
                      onCheckedChange={() => toggleSelect(c.id)}
                      disabled={!!c.inContractHold || !!c.membershipArrearsHold}
                      aria-label={c.inContractHold
                        ? "Commission held until this booking's departure date has passed"
                        : c.membershipArrearsHold
                        ? "Commission held while the agent has outstanding monthly membership arrears"
                        : `Select commission claim for ${c.booking?.clientName ?? c.agentName}`}
                    />
                  </td>
                )}
                <td data-label="Client / PTS Ref" className="py-3 px-3 font-medium [overflow-wrap:anywhere]">
                  <div className="flex flex-col gap-1">
                    <span>{c.booking?.clientName ?? "—"}</span>
                    <div>
                      {c.booking?.ptsRef ? <CopyableRef value={c.booking.ptsRef} className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]" /> : <span className="text-muted-foreground text-xs">—</span>}
                    </div>
                    <div className="flex gap-1 flex-wrap">
                      {c.hasOutstandingRefund && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium bg-red-100 text-red-700 border border-red-200 rounded px-1.5 py-0.5">
                          <AlertTriangle className="h-2.5 w-2.5" /> Refund Pending
                        </span>
                      )}
                      {c.hasOutstandingAmendment && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium bg-orange-100 text-orange-700 border border-orange-200 rounded px-1.5 py-0.5">
                          <AlertTriangle className="h-2.5 w-2.5" /> Amendment Pending
                        </span>
                      )}
                      {c.hasOutstandingReimbursement && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-violet-200 bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-800">
                          <AlertTriangle className="h-2.5 w-2.5" /> Reimbursement Pending
                        </span>
                      )}
                      {c.inContract && (
                        <span className={`inline-flex items-center gap-0.5 text-[10px] font-medium rounded px-1.5 py-0.5 ${c.inContractHold ? "bg-rose-100 text-rose-800 border border-rose-200" : "bg-emerald-100 text-emerald-800 border border-emerald-200"}`} title={c.inContractHold ? "Commission remains held until this booking's departure date has passed" : "Agent remains In Contract, but this client has travelled and commission may proceed"}>
                          <AlertTriangle className="h-2.5 w-2.5" /> {c.inContractHold ? "In Contract — Hold" : "In Contract — Travel Complete"}
                        </span>
                      )}
                      {c.membershipArrearsHold && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-rose-200 bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-800"
                          title={`Commission is held until the agent's monthly membership arrears are resolved${c.membershipLastFailedAt ? ` (latest failed collection: ${formatDate(c.membershipLastFailedAt)})` : ""}.`}
                        >
                          <AlertTriangle className="h-2.5 w-2.5" /> Membership arrears — Hold{c.membershipFailureCount ? ` (${c.membershipFailureCount})` : ""}
                        </span>
                      )}
                    </div>
                  </div>
                </td>
                <td data-label="Agent" className="py-3 px-3">
                  <AgentCell claim={c} />
                </td>
                <td data-label="Departure" className="py-3 px-3">{formatDate(c.booking?.departureDate)}</td>
                <td data-label="Expected Comm. / VAT" className="py-3 px-3">
                  <p className="font-semibold tabular-nums">{c.booking?.expectedCommission != null ? `£${Number(c.booking.expectedCommission).toFixed(2)}` : "—"}</p>
                  <label className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    VAT (£)
                  <input
                    aria-label={`VAT for ${c.booking?.clientName ?? c.agentName}`}
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={vatEditing[c.id] !== undefined ? vatEditing[c.id] : (c.vatAmount != null ? Number(c.vatAmount).toFixed(2) : "")}
                    onChange={(e) => setVatEditing((prev) => ({ ...prev, [c.id]: e.target.value }))}
                    onBlur={() => handleVatBlur(c.id)}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                    className="w-24 h-7 px-2 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-[#25736F]"
                  />
                  </label>
                  <OrbitFinancialWarning snapshot={c.booking?.orbitFinancialSnapshot} />
                </td>
                <td data-label="Status" className="py-3 px-3">
                  <Badge
                    variant="outline"
                    className={"whitespace-normal " + (
                      c.status === "paid"
                        ? "border-emerald-500 text-emerald-600"
                        : c.status === "awaiting_payment"
                        ? "border-amber-500 text-amber-600"
                        : "border-orange-500 text-orange-600"
                    )}
                  >
                    {c.status === "paid" ? "Paid" : c.status === "awaiting_payment" ? "Awaiting Payment" : "Processing"}
                  </Badge>
                  {c.status === "paid" && c.agentPaymentReceivedAt && (
                    <p className="mt-1 text-[10px] text-emerald-700">
                      Payment received — Agent confirmed {formatDate(c.agentPaymentReceivedAt)}
                    </p>
                  )}
                  {c.hasKeyTransferSupplier && <p className="mt-2 text-xs font-medium text-amber-800">Check PTS suppliers</p>}
                </td>
                <td data-label="Actions" className="py-3 px-3">
                  <div className="portal-action-row flex-col items-stretch gap-1 [&>button]:whitespace-normal [&>button]:h-auto [&>button]:min-h-8">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => navigate(`/bookings/${c.bookingId}`)}
                      className="text-xs"
                    >
                      View
                    </Button>
                    {showSelect && (c.status === "processing") && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => markPaidMutation.mutate({ claimIds: [c.id] })}
                        disabled={markPaidMutation.isPending || !!c.membershipArrearsHold}
                        title={c.membershipArrearsHold ? "Resolve the agent's monthly membership arrears in CRM before processing this commission." : undefined}
                        className="text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 text-xs"
                      >
                        Process in PTS
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDeleteTarget(c)}
                      aria-label={`Delete commission claim for ${c.booking?.clientName ?? c.agentName}`}
                      className="text-red-500 hover:text-red-600 hover:bg-red-50 text-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </td>
              </tr>
              <tr className="commission-claim-secondary border-b border-border">
                <td colSpan={showSelect ? 7 : 6} className="px-3 pb-3">
                  <details className="commission-claim-details rounded-md border border-border bg-muted/20">
                    <summary aria-label={`Details for ${c.booking?.clientName ?? c.agentName}`} className="cursor-pointer rounded-md px-3 py-2 text-xs font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2">
                      Orbit financials, processing &amp; supplier details
                    </summary>
                    <div className="grid min-w-0 gap-4 border-t border-border p-3 md:grid-cols-3">
                      <section aria-label="Orbit financials" className="min-w-0 [&>div]:min-w-0">
                        <h3 className="mb-2 text-xs font-semibold">Orbit financials</h3>
                        <OrbitFinancialSummary snapshot={c.booking?.orbitFinancialSnapshot} />
                      </section>
                      <section aria-label="Processing metadata" className="min-w-0">
                        <h3 className="mb-2 text-xs font-semibold">Processing metadata</h3>
                        <dl className="space-y-2 text-xs [overflow-wrap:anywhere]">
                          <div><dt className="text-muted-foreground">Type</dt><dd className="capitalize">{c.bookingType ?? "—"}</dd></div>
                          <div><dt className="text-muted-foreground">Claimed On</dt><dd>{formatDate(c.claimedAt)}</dd></div>
                          {!showSelect && <div><dt className="text-muted-foreground">Processed On</dt><dd>{formatDate(c.paidAt)}</dd></div>}
                          {!showSelect && <div><dt className="text-muted-foreground">Processed By</dt><dd>{c.paidByName ?? "—"}</dd></div>}
                        </dl>
                      </section>
                      <section aria-label="Supplier details" className="min-w-0">
                        <h3 className="mb-2 text-xs font-semibold">Key suppliers</h3>
                        {c.hasKeyTransferSupplier ? (
                          <div className="space-y-1">
                            <Badge variant="outline" className="border-amber-400 bg-amber-50 text-amber-800 whitespace-normal">Check PTS suppliers</Badge>
                            <p className="text-[11px] text-muted-foreground">Suntransfers / Transferz / Holiday Extras</p>
                          </div>
                        ) : c.bookingCompleteConfirmed ? (
                          <span className="text-xs text-muted-foreground">No declared</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">Historic claim</span>
                        )}
                      </section>
                    </div>
                  </details>
                </td>
              </tr>
              </Fragment>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export default function AdminCommissions() {
  const [, navigate] = useLocation();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [deleteTarget, setDeleteTarget] = useState<ClaimRow | null>(null);
  const [vatEditing, setVatEditing] = useState<Record<number, string>>({});
  const [sortOrder, setSortOrder] = useState<"oldest" | "newest">("oldest");
  const [paidPage, setPaidPage] = useState(1);
  const [commissionSearch, setCommissionSearch] = useState("");
  const [agentFilter, setAgentFilter] = useState("all");
  const [agentReadyDeparture, setAgentReadyDeparture] = useState<AgentReadyDepartureFilter>("all");
  const [agentReadySort, setAgentReadySort] = useState<AgentReadySort>("departure-oldest");
  const [agentReadyToday, setAgentReadyToday] = useState(() => getLondonToday());
  const [agentReadyReminderConfirmOpen, setAgentReadyReminderConfirmOpen] = useState(false);
  const [agentReadyActionTarget, setAgentReadyActionTarget] = useState<AgentReadyActionTarget | null>(null);
  const PAID_CLAIMS_PER_PAGE = 20;

  // Refresh only the browser's calendar boundary, never bookings or reminders.
  useEffect(() => {
    const refreshDay = () => setAgentReadyToday(getLondonToday());
    const timer = window.setInterval(refreshDay, 60_000);
    window.addEventListener("focus", refreshDay);
    document.addEventListener("visibilitychange", refreshDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshDay);
      document.removeEventListener("visibilitychange", refreshDay);
    };
  }, []);

  // VAT import state
  const [vatImportOpen, setVatImportOpen] = useState(false);
  const [vatPreviewRows, setVatPreviewRows] = useState<VatPreviewRow[]>([]);
  const [vatCsvRows, setVatCsvRows] = useState<{ ref: string; clientName: string; vat: number }[]>([]);
  const [vatPreviewing, setVatPreviewing] = useState(false);
  const [vatApplying, setVatApplying] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const utils = trpc.useUtils();

  const updateVatMutation = trpc.commissionClaims.updateVat.useMutation({
    onSuccess: (_data, vars) => {
      utils.commissionClaims.all.setData(undefined, (prev) =>
        prev ? prev.map((c) => c.id === vars.claimId ? { ...c, vatAmount: vars.vatAmount !== null ? String(vars.vatAmount) : null } : c) : prev
      );
      utils.commissionClaims.all.invalidate();
      toast.success(vars.vatAmount === null ? "VAT cleared" : `VAT of £${vars.vatAmount.toFixed(2)} saved`);
    },
    onError: (err) => toast.error(err.message),
  });

  const applyVatMutation = trpc.commissionClaims.applyVatFromCsv.useMutation({
    onSuccess: (data) => {
      toast.success(`VAT updated on ${data.updated} commission claim(s).`);
      setVatImportOpen(false);
      setVatPreviewRows([]);
      setVatCsvRows([]);
      utils.commissionClaims.all.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  const previewVatQuery = trpc.commissionClaims.previewVatFromCsv.useQuery(
    { rows: vatCsvRows },
    { enabled: vatCsvRows.length > 0 && vatImportOpen }
  );

  useEffect(() => {
    if (previewVatQuery.data) {
      setVatPreviewRows(previewVatQuery.data as VatPreviewRow[]);
      setVatPreviewing(false);
    }
  }, [previewVatQuery.data]);

  useEffect(() => {
    if (previewVatQuery.error) {
      toast.error(previewVatQuery.error.message);
      setVatPreviewing(false);
    }
  }, [previewVatQuery.error]);

  const { data: claims, isLoading } = trpc.commissionClaims.all.useQuery();
  const { data: agentReadyUnclaimed, isLoading: agentReadyIsLoading, error: agentReadyError } = trpc.commissionDue.agentReadyUnclaimed.useQuery();
  const sendAgentReadyRemindersMutation = trpc.commissionDue.sendAgentReadyUnclaimedReminders.useMutation({
    onSuccess: (result) => {
      setAgentReadyReminderConfirmOpen(false);
      if (result.emailsSent === 0) {
        toast.message("No commission reminder emails were sent.", {
          description: result.agentsWithUnclaimedBookings === 0
            ? "There are no agent-ready, unclaimed bookings at present."
            : result.agentsEligible === 0
              ? "All listed agents are no longer eligible for commission reminder emails."
              : "Check the agent email addresses before trying again.",
        });
      } else {
        toast.success(`Sent ${result.emailsSent} commission reminder${result.emailsSent === 1 ? "" : "s"} covering ${result.bookingsIncluded} booking${result.bookingsIncluded === 1 ? "" : "s"}.`);
      }
      if (result.agentsWithoutEmail > 0) {
        toast.message(`${result.agentsWithoutEmail} agent${result.agentsWithoutEmail === 1 ? " has" : "s have"} no email address and could not be included.`);
      }
      if (result.failures.length > 0) {
        toast.error(`Could not send to: ${result.failures.join(", ")}`);
      }
      utils.commissionDue.agentReadyUnclaimed.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });
  const deleteClaimMutation = trpc.commissionClaims.deleteClaim.useMutation({
    onMutate: async (vars) => {
      await utils.commissionClaims.all.cancel();
      const prev = utils.commissionClaims.all.getData();
      utils.commissionClaims.all.setData(undefined, (old) =>
        old ? old.filter((c) => c.id !== vars.claimId) : old
      );
      return { prev };
    },
    onSuccess: () => {
      toast.success("Commission claim deleted.");
      setDeleteTarget(null);
      utils.commissionClaims.all.invalidate();
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) utils.commissionClaims.all.setData(undefined, ctx.prev);
      toast.error(err.message);
    },
  });

  const markPaidMutation = trpc.commissionClaims.markPaid.useMutation({
    onMutate: async (vars) => {
      await utils.commissionClaims.all.cancel();
      const prev = utils.commissionClaims.all.getData();
      const now = new Date();
      utils.commissionClaims.all.setData(undefined, (old) =>
        old ? old.map((c) =>
          vars.claimIds.includes(c.id)
            ? { ...c, status: 'awaiting_payment', paidAt: now }
            : c
        ) : old
      );
      return { prev };
    },
    onSuccess: (_data, vars) => {
      toast.success(`${vars.claimIds.length} commission(s) processed and moved to Due for Payment.`);
      setSelectedIds(new Set());
      utils.commissionClaims.all.invalidate();
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) utils.commissionClaims.all.setData(undefined, ctx.prev);
      toast.error(err.message);
    },
  });

  // Pending review state
  const [markClaimableTarget, setMarkClaimableTarget] = useState<ClaimRow | null>(null);
  const [confirmClaimOutstandingActions, setConfirmClaimOutstandingActions] = useState(false);
  const [topUpTarget, setTopUpTarget] = useState<ClaimRow | null>(null);
  const [topUpAmount, setTopUpAmount] = useState("");
  const [topUpNote, setTopUpNote] = useState("");

  const markClaimableMutation = trpc.commissionClaims.markClaimable.useMutation({
    onMutate: async (vars) => {
      await utils.commissionClaims.all.cancel();
      const prev = utils.commissionClaims.all.getData();
      utils.commissionClaims.all.setData(undefined, (old) =>
        old ? old.map((c) =>
          c.id === vars.claimId ? { ...c, status: 'processing' } : c
        ) : old
      );
      return { prev };
    },
    onSuccess: () => {
      toast.success("Claim marked as claimable — moved to Processing.");
      setMarkClaimableTarget(null);
      setConfirmClaimOutstandingActions(false);
      utils.commissionClaims.all.invalidate();
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) utils.commissionClaims.all.setData(undefined, ctx.prev);
      toast.error(err.message);
    },
  });

  const requestTopUpMutation = trpc.commissionClaims.requestTopUp.useMutation({
    onMutate: async (vars) => {
      await utils.commissionClaims.all.cancel();
      const prev = utils.commissionClaims.all.getData();
      utils.commissionClaims.all.setData(undefined, (old) =>
        old ? old.map((c) =>
          c.id === vars.claimId ? { ...c, status: 'top_up_required' } : c
        ) : old
      );
      return { prev };
    },
    onSuccess: () => {
      toast.success("Top-up request sent to agent.");
      setTopUpTarget(null);
      setTopUpAmount("");
      setTopUpNote("");
      utils.commissionClaims.all.invalidate();
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) utils.commissionClaims.all.setData(undefined, ctx.prev);
      toast.error(err.message);
    },
  });

  const sendTopUpRemindersMutation = trpc.commissionClaims.sendTopUpReminders.useMutation({
    onSuccess: (result) => {
      if (result.emailsSent === 0) {
        toast.message("No top-up reminder emails were sent.", {
          description: result.agentsWithOutstandingClaims === 0
            ? "There are no files currently awaiting a top-up."
            : "Check the agent email addresses before trying again.",
        });
      } else {
        toast.success(`Sent ${result.emailsSent} grouped reminder${result.emailsSent === 1 ? "" : "s"} covering ${result.claimsIncluded} file${result.claimsIncluded === 1 ? "" : "s"}.`);
      }
      if (result.failures.length > 0) {
        toast.error(`Could not send to: ${result.failures.join(", ")}`);
      }
      utils.commissionClaims.all.invalidate();
    },
    onError: (error) => toast.error(error.message),
  });

  const allClaims = (claims ?? []) as ClaimRow[];
  const allAgentReadyUnclaimed = (agentReadyUnclaimed ?? []) as AgentReadyUnclaimedRow[];
  const agentReadyRecipientCount = useMemo(
    () => new Set(allAgentReadyUnclaimed
      .filter((booking) => booking.agentCanReceiveReminder)
      .map((booking) => booking.agentId)).size,
    [allAgentReadyUnclaimed],
  );
  const commissionAgents = useMemo(
    () => Array.from(new Map(
      [
        ...allClaims.map((claim) => [claim.agentId, { id: claim.agentId, name: claim.agentName }] as const),
        ...allAgentReadyUnclaimed.map((booking) => [booking.agentId, { id: booking.agentId, name: booking.agentName }] as const),
      ],
    ).values()).sort((a, b) => a.name.localeCompare(b.name, "en-GB")),
    [allClaims, allAgentReadyUnclaimed],
  );
  const filteredClaims = useMemo(
    () => allClaims.filter((claim) => {
      const matchesAgent = agentFilter === "all" || claim.agentId === Number(agentFilter);
      return matchesAgent && claimMatchesCommissionSearch(claim, commissionSearch);
    }),
    [allClaims, agentFilter, commissionSearch],
  );
  const hasCommissionFilters = agentFilter !== "all" || commissionSearch.trim().length > 0 || agentReadyDeparture !== "all";
  const filteredAgentReadyUnclaimed = useMemo(
    () => sortAgentReadyRows(allAgentReadyUnclaimed.filter((booking) => {
      const matchesAgent = agentFilter === "all" || booking.agentId === Number(agentFilter);
      return matchesAgent && agentReadyMatchesCommissionSearch(booking, commissionSearch)
        && matchesAgentReadyDeparture(booking.departureDate, agentReadyDeparture, agentReadyToday);
    }), agentReadySort),
    [allAgentReadyUnclaimed, agentFilter, commissionSearch, agentReadyDeparture, agentReadySort, agentReadyToday],
  );

  useEffect(() => {
    setPaidPage(1);
  }, [agentFilter, commissionSearch]);

  const sortClaims = (rows: ClaimRow[]) => sortRowsByDate(rows, (claim) => claim.claimedAt, sortOrder);
  const pendingReview = sortClaims(filteredClaims.filter((c) => c.status === "pending"));
  const topUpRequired = sortClaims(filteredClaims.filter((c) => c.status === "top_up_required"));
  const processing = sortClaims(filteredClaims.filter((c) => c.status === "processing"));
  const awaitingPayment = sortClaims(filteredClaims.filter((c) => c.status === "awaiting_payment"));
  const claimed = awaitingPayment;
  const paid = sortClaims(filteredClaims.filter((c) => c.status === "paid"));
  const noticeHold = sortClaims(filteredClaims.filter((c) => c.status === "notice_hold"));
  const { rows: pagedPaid, safePage: safePaidPage, totalPages: paidTotalPages } = getPage(paid, paidPage, PAID_CLAIMS_PER_PAGE);

  const toggleSelect = (id: number) => {
    const claim = allClaims.find((item) => item.id === id);
    if (claim?.inContractHold) {
      toast.error("This claim is held because the booking's departure date has not yet passed.");
      return;
    }
    if (claim?.membershipArrearsHold) {
      toast.error("This claim is held until the agent's outstanding monthly membership arrears are resolved.");
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = (rows: ClaimRow[]) => {
    const selectable = getSelectableCommissionRows(rows);
    if (selectable.length === 0) {
      toast.error("All of these claims are held due to an outstanding notice-period or monthly membership arrears check.");
      return;
    }
    const allSelected = selectable.every((r) => selectedIds.has(r.id));
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        selectable.forEach((r) => next.delete(r.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        selectable.forEach((r) => next.add(r.id));
        return next;
      });
    }
  };

  const handleMarkPaid = () => {
    if (selectedIds.size === 0) return;
    markPaidMutation.mutate({ claimIds: Array.from(selectedIds) });
  };

  const handleVatBlur = (claimId: number) => {
    const raw = vatEditing[claimId];
    if (raw === undefined) return;
    const parsed = raw.trim() === "" ? null : parseFloat(raw);
    if (parsed !== null && isNaN(parsed)) { toast.error("Invalid VAT amount"); return; }
    updateVatMutation.mutate({ claimId, vatAmount: parsed });
    setVatEditing((prev) => { const n = { ...prev }; delete n[claimId]; return n; });
  };

  const releaseNoticeClaim = trpc.commissionClaims.releaseNoticeClaim.useMutation({
    onMutate: async (vars: { claimId: number }) => {
      await utils.commissionClaims.all.cancel();
      const prev = utils.commissionClaims.all.getData();
      utils.commissionClaims.all.setData(undefined, (old) =>
        old ? old.map((c) => c.id === vars.claimId ? { ...c, status: 'processing' } : c) : old
      );
      return { prev };
    },
    onSuccess: () => {
      toast.success("Claim released to Processing.");
      utils.commissionClaims.all.invalidate();
    },
    onError: (err: { message: string }, _vars: unknown, ctx: { prev?: typeof claims } | undefined) => {
      if (ctx?.prev) utils.commissionClaims.all.setData(undefined, ctx.prev);
      toast.error(err.message);
    },
  });

  const exportCSV = (rows: ClaimRow[], filename: string) => {
    const headers = ["Client", "Agent", "Agent Email", "Bank Account Name", "Sort Code", "Account Number", "Departure", "Expected Commission (£)", "VAT (£)", "Booking Type", "Claimed On", "Processed On", "Processed By", "Status"];
    const csvRows = rows.map((c) => [
      c.booking?.clientName ?? "",
      c.agentName,
      c.agentEmail,
      c.bankAccountName ?? "",
      c.bankSortCode ?? "",
      c.bankAccountNumber ?? "",
      formatDate(c.booking?.departureDate),
      c.booking?.expectedCommission != null ? Number(c.booking.expectedCommission).toFixed(2) : "",
      c.vatAmount != null ? Number(c.vatAmount).toFixed(2) : "",
      c.bookingType ?? "",
      formatDate(c.claimedAt),
      formatDate(c.paidAt),
      c.paidByName ?? "",
      c.status === "paid" ? "Paid" : c.status === "awaiting_payment" ? "Awaiting Payment" : "Processing",
    ]);
    const csv = [headers, ...csvRows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const rows = parseCsvToObjects(text);
      const mapped = rows
        .map((r) => ({
          ref: (r["Booking Ref"] ?? r["Booking Reference"] ?? "").trim(),
          clientName: (r["Client Name"] ?? r["Client"] ?? "").trim(),
          vat: parseFloat(r["VAT"] ?? "0") || 0,
        }))
        .filter((r) => r.ref);
      if (mapped.length === 0) {
        toast.error("No valid rows found in CSV. Check the Booking Ref and VAT columns.");
        return;
      }
      setVatPreviewing(true);
      setVatCsvRows(mapped);
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleApplyVat = () => {
    const updates = vatPreviewRows
      .filter((r) => r.status === "matched" && r.claimId !== null)
      .map((r) => ({ claimId: r.claimId!, vat: r.vat }));
    if (updates.length === 0) {
      toast.error("No matched claims to update.");
      return;
    }
    setVatApplying(true);
    applyVatMutation.mutate({ updates });
  };

  const matchedRows = vatPreviewRows.filter((r) => r.status === "matched");
  const noBookingRows = vatPreviewRows.filter((r) => r.status === "no_booking");
  const noClaimRows = vatPreviewRows.filter((r) => r.status === "no_claim");

  // Shared props passed down to the module-scope ClaimTable
  const tableProps = { selectedIds, vatEditing, setVatEditing, toggleSelectAll, toggleSelect, handleVatBlur, markPaidMutation, setDeleteTarget, navigate };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-[#25736F]" />
      </div>
    );
  }

  return (
    <div className="portal-page portal-v2-page portal-commissions-page space-y-6 p-4 sm:p-6">
      <div className="portal-page-header mb-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Commission Management</h1>
          <p className="text-muted-foreground mt-1">Review and process agent commission claims.</p>
        </div>
      </div>

      {/* Summary */}
      <div className="portal-v2-metrics grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-6 gap-3">
        <Card className="portal-panel border-yellow-400">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <Clock className="h-4 w-4 text-yellow-500" />
              <div>
                <p className="text-2xl font-bold text-yellow-500">{pendingReview.length}</p>
                <p className="text-xs text-muted-foreground">Pending Review</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel border-red-400">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <TrendingDown className="h-4 w-4 text-red-500" />
              <div>
                <p className="text-2xl font-bold text-red-500">{topUpRequired.length}</p>
                <p className="text-xs text-muted-foreground">Top-Up Required</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel border-amber-400">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <Clock className="h-4 w-4 text-amber-500" />
              <div>
                <p className="text-2xl font-bold text-orange-500">{processing.length}</p>
                <p className="text-xs text-muted-foreground">Processing</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel border-blue-400">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <CheckCircle className="h-4 w-4 text-blue-500" />
              <div>
                <p className="text-2xl font-bold text-blue-500">{claimed.length}</p>
                <p className="text-xs text-muted-foreground">Due for Payment</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel border-emerald-400">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <CheckCircle className="h-4 w-4 text-emerald-500" />
              <div>
                <p className="text-2xl font-bold text-emerald-500">{paid.length}</p>
                <p className="text-xs text-muted-foreground">Paid</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel border-border">
          <CardContent className="pt-4 pb-4">
            <div className="portal-action-row flex-wrap items-center">
              <Banknote className="h-4 w-4 text-muted-foreground" />
              <div>
                <p className="text-2xl font-bold">{filteredClaims.length}</p>
                <p className="text-xs text-muted-foreground">{hasCommissionFilters ? "Matching Claims" : "Total Claims"}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="portal-v2-workspace portal-v2-workspace-single grid min-w-0 gap-6">
      <section aria-label="Commission processing tools" className="min-w-0">
        <section className="portal-v2-section portal-panel p-4 space-y-3">
          <h2 className="text-sm font-semibold">Processing tools</h2>
        <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center">
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted-foreground">
            Order
            <select
              value={sortOrder}
              onChange={(e) => { setSortOrder(e.target.value as "oldest" | "newest"); setPaidPage(1); }}
              className="h-9 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
            >
              <option value="oldest">Oldest claim first</option>
              <option value="newest">Newest claim first</option>
            </select>
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { setVatImportOpen(true); setVatPreviewRows([]); setVatCsvRows([]); }}
            className="gap-2 border-[#25736F] text-[#25736F] hover:bg-[#E6F4F1]"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Import VAT from CSV
          </Button>
          {selectedIds.size > 0 && (
            <Button
              onClick={handleMarkPaid}
              disabled={markPaidMutation.isPending}
              className="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold"
            >
              {markPaidMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Banknote className="h-4 w-4 mr-2" />
              )}
              Process in PTS ({selectedIds.size})
            </Button>
          )}
        </div>
          <p className="text-xs text-muted-foreground">Review approval and Process in PTS prepare claims for Awaiting Payment, not actual payout. Staff confirmation of payment via remittance push marks eligible claims Paid; agent receipt confirmation is optional and separate. Use the selected queue to review each file and its holds.</p>
        </section>
      </section>
      <section aria-label="Commission working queue" className="portal-v2-main min-w-0 space-y-4">
        <h2 className="text-lg font-semibold">Claim working queue</h2>
      <div className="portal-panel mb-6 p-4">
        <div className="portal-filters flex-col flex-wrap items-stretch lg:flex-row lg:items-end">
          <label className="block flex-1">
            <span className="mb-1.5 block text-sm font-medium text-foreground">Search commission work</span>
            <span className="relative block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={commissionSearch}
                onChange={(event) => setCommissionSearch(event.target.value)}
                placeholder="Client, agent, PTS ref, Topdog ref or booking ID…"
                className="pl-9"
                aria-label="Search commission work by client, agent or reference"
              />
            </span>
          </label>
          <label className="block lg:w-60">
            <span className="mb-1.5 block text-sm font-medium text-foreground">Agent</span>
            <select
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-[#25736F]"
              aria-label="Filter commission claims by agent"
            >
              <option value="all">All agents</option>
              {commissionAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>{agent.name}</option>
              ))}
            </select>
          </label>
          {hasCommissionFilters && (
            <Button
              type="button"
              variant="ghost"
              className="h-10 gap-1.5 text-muted-foreground"
              onClick={() => { setCommissionSearch(""); setAgentFilter("all"); setAgentReadyDeparture("all"); }}
            >
              <X className="h-4 w-4" />Clear filters
            </Button>
          )}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Showing <strong className="text-foreground">{filteredClaims.length}</strong> of {allClaims.length} commission claim{allClaims.length === 1 ? "" : "s"} and <strong className="text-foreground">{filteredAgentReadyUnclaimed.length}</strong> agent-ready unclaimed file{filteredAgentReadyUnclaimed.length === 1 ? "" : "s"}.
        </p>
      </div>

      <Tabs className="min-w-0" defaultValue="processing">
        <TabsList className="mb-4 flex-wrap h-auto gap-1">
          <TabsTrigger value="agent_ready">
            Agent-ready, unclaimed
            {filteredAgentReadyUnclaimed.length > 0 && (
              <span className="ml-2 bg-teal-600 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {filteredAgentReadyUnclaimed.length}
              </span>
            )}
          </TabsTrigger>
          {noticeHold.length > 0 && (
            <TabsTrigger value="notice_hold">
              Notice Period
              <span className="ml-2 bg-purple-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {noticeHold.length}
              </span>
            </TabsTrigger>
          )}
          <TabsTrigger value="top_up">
            Top-Up Required
            {topUpRequired.length > 0 && (
              <span className="ml-2 bg-red-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {topUpRequired.length}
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
          <TabsTrigger value="claimed">
            Due for Payment
            {claimed.length > 0 && (
              <span className="ml-2 bg-blue-500 text-white text-xs font-bold rounded-full px-2 py-0.5">
                {claimed.length}
              </span>
            )}
          </TabsTrigger>
            <TabsTrigger value="paid">Paid</TabsTrigger>
        </TabsList>

        <TabsContent value="agent_ready" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="portal-page-header flex-col pb-3 sm:flex-row">
              <div>
                <CardTitle className="text-base">Agent-ready, not yet claimed</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">
                  These bookings have already been marked Commission Claimable. They are shown for follow-up only, not as new Commission Due reviews.
                </p>
                <p className="mt-2 text-xs text-muted-foreground">Use Request top-up for a PTS shortfall, or Admin claim to claim for the agent with a VAT review and move to Processing. Neither action records payment.</p>
                <p className="mt-3 max-w-3xl rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-950">
                  <strong>Historic imports:</strong> some files may show as ready to claim even though commission was paid before they were imported. If an agent confirms this, ask them to add a message to the relevant booking so the JLT team can review and update it.
                </p>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  Reminder emails are sent only to active agents and agents in notice. Departed, inactive, paused, suspended and onboarding accounts remain visible for audit purposes but are skipped.
                  {" "}Filters do not change reminder recipients: reminders cover all eligible unclaimed files.
                </p>
              </div>
              <Button
                size="sm"
                className="gap-2"
                onClick={() => setAgentReadyReminderConfirmOpen(true)}
                disabled={agentReadyRecipientCount === 0 || sendAgentReadyRemindersMutation.isPending}
              >
                {sendAgentReadyRemindersMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send reminders to all agents
              </Button>
            </CardHeader>
            <div className="border-b border-border px-4 pb-4 sm:px-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
                <label className="block min-w-0 sm:w-56">
                  <span className="mb-1.5 block text-sm font-medium">Departure</span>
                  <select
                    value={agentReadyDeparture}
                    onChange={(event) => setAgentReadyDeparture(event.target.value as AgentReadyDepartureFilter)}
                    aria-label="Filter agent-ready files by departure"
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#25736F]"
                  >
                    <option value="all">All departure dates</option>
                    <option value="passed">Departure passed</option>
                    <option value="upcoming">Today or upcoming</option>
                    <option value="unknown">Missing / invalid date</option>
                  </select>
                </label>
                <label className="block min-w-0 sm:w-64">
                  <span className="mb-1.5 block text-sm font-medium">Sort files</span>
                  <select
                    value={agentReadySort}
                    onChange={(event) => setAgentReadySort(event.target.value as AgentReadySort)}
                    aria-label="Sort agent-ready files"
                    className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#25736F]"
                  >
                    <option value="departure-oldest">Departure: oldest first</option>
                    <option value="departure-newest">Departure: newest first</option>
                    <option value="supplier-oldest">Supplier payment: oldest first</option>
                    <option value="supplier-newest">Supplier payment: newest first</option>
                    <option value="agent-az">Agent: A–Z</option>
                    <option value="client-az">Client: A–Z</option>
                    <option value="commission-highest">Expected commission: highest first</option>
                    <option value="commission-lowest">Expected commission: lowest first</option>
                  </select>
                </label>
                <Button type="button" variant="ghost" className="h-10 sm:w-auto" onClick={() => { setAgentReadyDeparture("all"); setAgentReadySort("departure-oldest"); }}>
                  Reset view
                </Button>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">Departure passed means before today in UK time; today's departures are not included. Missing or invalid dates are shown last when sorting by date.</p>
              {!agentReadyIsLoading && !agentReadyError && (
                <p aria-label="Agent-ready file count" aria-live="polite" className="mt-2 text-sm text-muted-foreground">
                  Showing <strong className="text-foreground">{filteredAgentReadyUnclaimed.length}</strong> of {allAgentReadyUnclaimed.length} agent-ready unclaimed file{allAgentReadyUnclaimed.length === 1 ? "" : "s"}.
                </p>
              )}
            </div>
            <CardContent className="p-0">
              {agentReadyError ? (
                <div role="alert" className="px-4 py-12 text-center text-sm text-muted-foreground">Could not load agent-ready unclaimed files. Refresh the page to try again.</div>
              ) : agentReadyIsLoading ? (
                <div role="status" className="py-12 text-center text-sm text-muted-foreground">Loading agent-ready unclaimed files…</div>
              ) : filteredAgentReadyUnclaimed.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground text-sm">No agent-ready unclaimed files match the current filters.</div>
              ) : (
                <div className="portal-table-scroll overflow-x-auto">
                  <table className="w-full min-w-[48rem] text-sm">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="py-3 px-4 text-left font-medium">Client</th>
                        <th className="py-3 px-4 text-left font-medium">PTS Ref</th>
                        <th className="py-3 px-4 text-left font-medium">Agent</th>
                        <th className="py-3 px-4 text-left font-medium">Final supplier payment</th>
                        <th className="py-3 px-4 text-left font-medium">Departure</th>
                        <th className="py-3 px-4 text-left font-medium">Expected commission</th>
                        <th className="py-3 px-4 text-left font-medium">Booking</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAgentReadyUnclaimed.map((booking) => (
                        <tr key={booking.id} data-agent-ready-booking-id={booking.id} className="border-b border-border hover:bg-accent/20 transition-colors">
                          <td className="py-3 px-4 font-medium">{booking.clientName}</td>
                          <td className="py-3 px-4">
                            {booking.ptsRef ? <CopyableRef value={booking.ptsRef} /> : <span className="text-xs text-muted-foreground">—</span>}
                          </td>
                          <td className="py-3 px-4">
                            <div className="w-36 max-w-[9rem] sm:w-40 sm:max-w-[10rem]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="min-w-0 truncate font-medium" title={booking.agentName}>{booking.agentName}</p>
                                {booking.agentPortalStatus === "suspended" && <Badge variant="outline" className="border-amber-200 bg-amber-50 px-1.5 text-[10px] text-amber-950">Suspended</Badge>}
                                {booking.agentPortalStatus === "cancelled" && <Badge variant="outline" className="border-red-200 bg-red-50 px-1.5 text-[10px] text-red-800">Cancelled</Badge>}
                              </div>
                              <p className="truncate text-xs text-muted-foreground" title={booking.agentEmail}>{booking.agentEmail}</p>
                            </div>
                          </td>
                          <td className="py-3 px-4">{formatAgentReadyDate(booking.finalSupplierPaymentDate)}</td>
                          <td className="py-3 px-4">
                            <div className="space-y-1">
                              <span className="block">{formatAgentReadyDate(booking.departureDate)}</span>
                              {matchesAgentReadyDeparture(booking.departureDate, "passed", agentReadyToday) && (
                                <Badge variant="outline" className="whitespace-nowrap border-amber-200 bg-amber-50 text-amber-950">Departure passed</Badge>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-medium">{formatGbp(booking.expectedCommission)}</td>
                          <td className="py-3 px-4">
                            <div className="flex flex-col items-start gap-1.5">
                              <Button variant="ghost" size="sm" asChild className="text-xs">
                                <a href={`/bookings/${booking.id}`} target="_blank" rel="noopener noreferrer">
                                  Open <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              </Button>
                              <Button type="button" variant="outline" size="sm" className="text-xs" disabled={agentReadyActionTarget !== null} onClick={() => setAgentReadyActionTarget({ ...booking, mode: "top_up" })}>Request top-up</Button>
                              <Button type="button" size="sm" className="text-xs" disabled={agentReadyActionTarget !== null} onClick={() => setAgentReadyActionTarget({ ...booking, mode: "claim" })}>Admin claim</Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {agentReadyActionTarget && (
          <AgentReadyActionsDialog key={`${agentReadyActionTarget.mode}:${agentReadyActionTarget.id}:${agentReadyActionTarget.agentId}`} target={agentReadyActionTarget} onClose={() => setAgentReadyActionTarget(null)} />
        )}

        {/* NOTICE PERIOD TAB */}
        <TabsContent value="notice_hold" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="pb-2">
              <div className="portal-page-header">
                <div>
                  <CardTitle className="text-base">Notice Period Claims</CardTitle>
                  <p className="text-sm text-muted-foreground mt-1">These claims were submitted by agents serving notice. Claims marked <strong>In Contract — Hold</strong> remain blocked only until that booking’s departure date has passed.</p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {noticeHold.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground text-sm">No notice period claims.</div>
              ) : (
                <div className="portal-table-scroll overflow-x-auto">
                  <table className="w-full min-w-[48rem] text-sm">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="py-3 px-4 text-left">Client</th>
                        <th className="py-3 px-4 text-left">Agent</th>
                        <th className="py-3 px-4 text-left">Agent Status</th>
                        <th className="py-3 px-4 text-left">Departure Date</th>
                        <th className="py-3 px-4 text-left">Commission</th>
                        <th className="py-3 px-4 text-left">Orbit financials</th>
                        <th className="py-3 px-4 text-left">Claimed On</th>
                        <th className="py-3 px-4 text-left">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {noticeHold.map((c) => {
                        const depDate = c.booking?.departureDate ? new Date(c.booking.departureDate) : null;
                        const departed = depDate ? depDate < new Date() : false;
                        return (
                          <tr key={c.id} className="border-b border-border hover:bg-muted/30">
                            <td className="py-3 px-4">
                              <div className="font-medium">{c.booking?.clientName ?? "—"}</div>
                              {c.booking?.ptsRef && <div className="text-xs text-muted-foreground">{c.booking.ptsRef}</div>}
                            </td>
                            <td className="py-3 px-4">
                              <AgentCell claim={c} />
                            </td>
                            <td className="py-3 px-4">
                              <Badge variant="outline" className={`text-xs ${c.inContractHold ? 'border-rose-500 text-rose-700 bg-rose-50' : c.inContract ? 'border-emerald-500 text-emerald-700 bg-emerald-50' : 'border-purple-500 text-purple-600'}`}>
                                {c.inContractHold ? 'In Contract — Hold' : c.inContract ? 'In Contract — Travel Complete' : ((c as any).agentPortalStatus === 'in_notice' ? 'In Notice' : ((c as any).agentPortalStatus ?? 'Unknown'))}
                              </Badge>
                            </td>
                            <td className="py-3 px-4">
                              <div className={departed ? 'text-emerald-600 font-semibold' : 'text-amber-600 font-semibold'}>
                                {depDate ? format(depDate, 'dd/MM/yyyy') : '—'}
                              </div>
                              {departed ? (
                                <div className="text-xs text-emerald-600">Client departed ✔</div>
                              ) : (
                                <div className="text-xs text-amber-600">Not yet departed</div>
                              )}
                            </td>
                            <td className="py-3 px-4 font-semibold">
                              {c.booking?.expectedCommission != null ? `£${Number(c.booking.expectedCommission).toFixed(2)}` : '—'}
                            </td>
                            <td className="py-3 px-4 align-top"><OrbitFinancialSummary snapshot={c.booking?.orbitFinancialSnapshot} /></td>
                            <td className="py-3 px-4 text-muted-foreground">{formatDate(c.claimedAt)}</td>
                            <td className="py-3 px-4">
                              <div className="portal-action-row flex-wrap items-center">
                                {c.inContractHold ? (
                                  <span className="max-w-[190px] text-xs font-medium leading-4 text-rose-700">
                                    In Contract — held until the booking’s departure date has passed
                                  </span>
                                ) : departed && (
                                  <Button
                                    size="sm"
                                    className="bg-emerald-500 hover:bg-emerald-600 text-white text-xs"
                                    onClick={() => releaseNoticeClaim.mutate({ claimId: c.id })}
                                    disabled={releaseNoticeClaim.isPending}
                                  >
                                    Release to Processing
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="text-muted-foreground hover:text-foreground"
                                  onClick={() => navigate(`/admin/bookings/${c.bookingId}`)}
                                >
                                  View
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* TOP-UP REQUIRED TAB */}
        <TabsContent value="top_up" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="portal-page-header flex-col pb-3 sm:flex-row">
              <div>
                <CardTitle className="text-base">Top-Up Required — Awaiting agent action</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">Files move here immediately when marked in minus. No future supplier payment date is needed.</p>
              </div>
              <Button
                size="sm"
                className="gap-2 bg-red-600 text-white hover:bg-red-700"
                onClick={() => sendTopUpRemindersMutation.mutate()}
                disabled={topUpRequired.length === 0 || sendTopUpRemindersMutation.isPending}
              >
                {sendTopUpRemindersMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send reminders to all agents
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {topUpRequired.length === 0 ? (
                <div className="py-12 text-center text-muted-foreground text-sm">No files awaiting top-up.</div>
              ) : (
                <div className="portal-table-scroll overflow-x-auto">
                  <table className="w-full min-w-[48rem] text-sm">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="py-3 px-4 text-left">Client</th>
                        <th className="py-3 px-4 text-left">Agent</th>
                        <th className="py-3 px-4 text-left">Departure</th>
                        <th className="py-3 px-4 text-left">Commission</th>
                        <th className="py-3 px-4 text-left">Orbit financials</th>
                        <th className="py-3 px-4 text-left">Top-Up Amount</th>
                        <th className="py-3 px-4 text-left">Note</th>
                        <th className="py-3 px-4 text-left">Requested</th>
                        <th className="py-3 px-4 text-left">Last reminder</th>
                        <th className="py-3 px-4 text-left">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topUpRequired.map((c) => (
                        <tr key={c.id} className="border-b border-border hover:bg-muted/30">
                          <td className="py-3 px-4">
                            <div className="font-medium">{c.booking?.clientName ?? "—"}</div>
                            {c.booking?.ptsRef && <div className="text-xs text-muted-foreground">{c.booking.ptsRef}</div>}
                          </td>
                          <td className="py-3 px-4">
                            <AgentCell claim={c} />
                          </td>
                          <td className="py-3 px-4">{c.booking?.departureDate ? format(new Date(c.booking.departureDate), "dd/MM/yyyy") : "—"}</td>
                          <td className="py-3 px-4 font-semibold">
                            {c.booking?.expectedCommission != null ? `£${Number(c.booking.expectedCommission).toFixed(2)}` : "—"}
                          </td>
                          <td className="py-3 px-4 align-top"><OrbitFinancialSummary snapshot={c.booking?.orbitFinancialSnapshot} /></td>
                          <td className="py-3 px-4 font-semibold text-red-500">
                            {c.topUpAmountPence != null ? `£${(Number(c.topUpAmountPence) / 100).toFixed(2)}` : "—"}
                          </td>
                          <td className="py-3 px-4 text-muted-foreground text-xs max-w-[200px]">
                            {c.topUpNote ?? "—"}
                          </td>
                          <td className="py-3 px-4 text-muted-foreground text-xs">{formatDate(c.topUpRequestedAt ?? c.claimedAt)}</td>
                          <td className="py-3 px-4 text-muted-foreground text-xs">{c.topUpNotifiedAt ? format(new Date(c.topUpNotifiedAt), "dd/MM/yyyy HH:mm") : "Not emailed"}</td>
                          <td className="py-3 px-4">
                            <div className="portal-action-row flex-wrap items-center">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setDeleteTarget(c)}
                                className="text-red-500 hover:text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* PROCESSING TAB */}
        <TabsContent value="processing" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="pb-2">
              <CardTitle className="portal-page-header text-base">
                <span>Processing — Claim in PTS to advance</span>
                <div className="portal-action-row flex-wrap items-center">
                  {processing.length > 0 && selectedIds.size === 0 && (
                    <Button variant="outline" size="sm" onClick={() => toggleSelectAll(processing)} disabled={!processing.some((claim) => !claim.inContractHold)} className="text-xs">
                      Select All
                    </Button>
                  )}
                  {processing.length > 0 && (
                    <Button variant="outline" size="sm" onClick={() => exportCSV(processing, `commissions-processing-${format(new Date(), "yyyy-MM-dd")}.csv`)} className="text-xs gap-1">
                      <Download size={13} /> Export CSV
                    </Button>
                  )}
                </div>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ClaimTable rows={processing} showSelect {...tableProps} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="claimed" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="pb-2">
              <CardTitle className="portal-page-header text-base">
                <span>Commission Due for Payment</span>
                {claimed.length > 0 && (
                  <Button variant="outline" size="sm" onClick={() => exportCSV(claimed, `commissions-claimed-${format(new Date(), "yyyy-MM-dd")}.csv`)} className="text-xs gap-1">
                    <Download size={13} /> Export CSV
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ClaimTable rows={claimed} {...tableProps} />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="paid" className="min-w-0">
          <Card className="portal-panel">
            <CardHeader className="pb-2">
              <CardTitle className="portal-page-header text-base">
                <span>Paid</span>
                {paid.length > 0 && (
                  <Button variant="outline" size="sm" onClick={() => exportCSV(paid, `commissions-paid-${format(new Date(), "yyyy-MM-dd")}.csv`)} className="text-xs gap-1">
                    <Download size={13} /> Export CSV
                  </Button>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <ClaimTable rows={pagedPaid} {...tableProps} />
              {paid.length > PAID_CLAIMS_PER_PAGE && (
                <div className="portal-action-row flex-col items-stretch justify-between border-t border-border px-4 py-3 text-sm sm:flex-row sm:items-center">
                  <span className="text-muted-foreground">
                    Showing {(safePaidPage - 1) * PAID_CLAIMS_PER_PAGE + 1}–{Math.min(safePaidPage * PAID_CLAIMS_PER_PAGE, paid.length)} of {paid.length} paid claims
                  </span>
                  <div className="portal-action-row flex-wrap items-center">
                    <Button variant="outline" size="sm" disabled={safePaidPage === 1} onClick={() => setPaidPage((page) => Math.max(1, page - 1))}>
                      Previous
                    </Button>
                    <span className="text-xs text-muted-foreground">Page {safePaidPage} of {paidTotalPages}</span>
                    <Button variant="outline" size="sm" disabled={safePaidPage === paidTotalPages} onClick={() => setPaidPage((page) => Math.min(paidTotalPages, page + 1))}>
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      </section>
      </div>

      {/* Mark Claimable confirmation dialog */}
      <AlertDialog open={!!markClaimableTarget} onOpenChange={(open) => { if (!open) { setMarkClaimableTarget(null); setConfirmClaimOutstandingActions(false); } }}>
        <AlertDialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Mark as Claimable</AlertDialogTitle>
            <AlertDialogDescription>
              Confirm you have reviewed the file for{" "}
              <strong>{markClaimableTarget?.booking?.clientName ?? "this booking"}</strong> by{" "}
              <strong>{markClaimableTarget?.agentName}</strong>. This will move the claim to{" "}
              <em>Processing</em> so it can be claimed in PTS.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {markClaimableTarget && (markClaimableTarget.hasOutstandingRefund || markClaimableTarget.hasOutstandingAmendment || markClaimableTarget.hasOutstandingReimbursement) && (
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={confirmClaimOutstandingActions}
                onChange={(event) => setConfirmClaimOutstandingActions(event.target.checked)}
              />
              <span>
                This booking still has outstanding {[
                  markClaimableTarget.hasOutstandingRefund ? "refunds" : null,
                  markClaimableTarget.hasOutstandingAmendment ? "amendments" : null,
                  markClaimableTarget.hasOutstandingReimbursement ? "reimbursements" : null,
                ].filter(Boolean).join(", ")}. I have reviewed the file and confirm commission should proceed.
              </span>
            </label>
          )}
          <AlertDialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-emerald-500 hover:bg-emerald-600 text-white"
              onClick={() => {
                if (!markClaimableTarget) return;
                const hasOutstanding = Boolean(
                  markClaimableTarget.hasOutstandingRefund
                  || markClaimableTarget.hasOutstandingAmendment
                  || markClaimableTarget.hasOutstandingReimbursement,
                );
                if (hasOutstanding && !confirmClaimOutstandingActions) {
                  toast.error("Please confirm that you have reviewed the outstanding booking items.");
                  return;
                }
                markClaimableMutation.mutate({
                  claimId: markClaimableTarget.id,
                  confirmOutstandingActions: hasOutstanding || undefined,
                });
              }}
              disabled={markClaimableMutation.isPending}
            >
              {markClaimableMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Mark Claimable"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={agentReadyReminderConfirmOpen} onOpenChange={setAgentReadyReminderConfirmOpen}>
        <AlertDialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Send commission claim reminders?</AlertDialogTitle>
            <AlertDialogDescription className="space-y-3">
              <span className="block">
                This will send <strong>one consolidated email to each of {agentReadyRecipientCount} agent{agentReadyRecipientCount === 1 ? "" : "s"}</strong>, covering their currently agent-ready, unclaimed bookings.
              </span>
              <span className="block">
                The list is checked again at send time, so bookings already claimed will not be included. Each email explains that historic imports can be incorrect and asks the agent to message on the booking if commission has already been paid.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <AlertDialogCancel disabled={sendAgentReadyRemindersMutation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                sendAgentReadyRemindersMutation.mutate();
              }}
              disabled={sendAgentReadyRemindersMutation.isPending || agentReadyRecipientCount === 0}
              className="gap-2"
            >
              {sendAgentReadyRemindersMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send {agentReadyRecipientCount} reminder{agentReadyRecipientCount === 1 ? "" : "s"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Request Top-Up dialog */}
      <Dialog open={!!topUpTarget} onOpenChange={(open) => { if (!open) { setTopUpTarget(null); setTopUpAmount(""); setTopUpNote(""); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <DialogHeader>
            <DialogTitle className="portal-action-row flex-wrap items-center">
              <TrendingDown className="h-5 w-5 text-red-500" />
              File in Minus — Request Top-Up
            </DialogTitle>
            <DialogDescription>
              Enter the amount the agent needs to top up for{" "}
              <strong>{topUpTarget?.booking?.clientName ?? "this booking"}</strong>. They will receive a notification
              and see an action point on their dashboard.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="topup-amount">Amount to Top Up (£)</Label>
              <Input
                id="topup-amount"
                type="number"
                min="0"
                step="0.01"
                placeholder="e.g. 45.00"
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="topup-note">Note to Agent (optional)</Label>
              <Textarea
                id="topup-note"
                placeholder="Explain why the top-up is needed..."
                value={topUpNote}
                onChange={(e) => setTopUpNote(e.target.value)}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => { setTopUpTarget(null); setTopUpAmount(""); setTopUpNote(""); }}>Cancel</Button>
            <Button
              onClick={() => {
                if (!topUpTarget) return;
                const pence = Math.round(parseFloat(topUpAmount) * 100);
                if (isNaN(pence) || pence <= 0) { toast.error("Please enter a valid amount."); return; }
                requestTopUpMutation.mutate({ claimId: topUpTarget.id, amountPence: pence, note: topUpNote || undefined });
              }}
              disabled={requestTopUpMutation.isPending}
              className="bg-red-500 hover:bg-red-600 text-white gap-2"
            >
              {requestTopUpMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <TrendingDown className="h-4 w-4" />}
              Send Top-Up Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation dialog */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <AlertDialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Commission Claim</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete the commission claim for{" "}
              <strong>{deleteTarget?.booking?.clientName ?? "this booking"}</strong> by{" "}
              <strong>{deleteTarget?.agentName}</strong>? The booking will be reverted to{" "}
              <em>Commission Claimable</em> so the agent can re-claim if needed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 text-white"
              onClick={() => deleteTarget && deleteClaimMutation.mutate({ claimId: deleteTarget.id })}
              disabled={deleteClaimMutation.isPending}
            >
              {deleteClaimMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Import VAT from CSV dialog */}
      <Dialog open={vatImportOpen} onOpenChange={(open) => { if (!open) { setVatImportOpen(false); setVatPreviewRows([]); setVatCsvRows([]); } }}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-4xl">
          <DialogHeader>
            <DialogTitle className="portal-action-row flex-wrap items-center">
              <FileSpreadsheet className="h-5 w-5 text-[#25736F]" />
              Import VAT from CSV
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              Upload your commissions spreadsheet. The portal will match each row to an existing commission claim
              using the <strong>Booking Ref</strong> (Topdog ref) column and fill in the <strong>VAT</strong> figure.
              Only rows with a matched claim will be updated — unmatched rows are shown for your review.
            </p>

            <div
              className="border-2 border-dashed border-[#25736F]/40 rounded-lg p-6 text-center cursor-pointer hover:border-[#25736F] transition-colors"
              onClick={() => fileInputRef.current?.click()}
            >
              <FileSpreadsheet className="h-8 w-8 mx-auto mb-2 text-[#25736F]" />
              <p className="text-sm font-medium">Click to select CSV file</p>
              <p className="text-xs text-muted-foreground mt-1">Expects columns: Booking Ref, Client Name, VAT</p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={handleCsvFileChange}
              />
            </div>

            {(vatPreviewing || previewVatQuery.isFetching) && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Matching {vatCsvRows.length} rows against commission claims…
              </div>
            )}

            {vatPreviewRows.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-emerald-600">
                    <CheckCheck className="h-4 w-4" />
                    {matchedRows.length} matched
                  </span>
                  {noBookingRows.length > 0 && (
                    <span className="flex items-center gap-1.5 text-sm font-medium text-red-500">
                      <XCircle className="h-4 w-4" />
                      {noBookingRows.length} booking not found
                    </span>
                  )}
                  {noClaimRows.length > 0 && (
                    <span className="flex items-center gap-1.5 text-sm font-medium text-amber-500">
                      <AlertCircle className="h-4 w-4" />
                      {noClaimRows.length} no claim on file
                    </span>
                  )}
                </div>

                {matchedRows.length > 0 && (
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Matched — will be updated</p>
                    <div className="portal-panel portal-table-scroll rounded-md border border-border overflow-x-auto">
                      <table className="w-full min-w-[48rem] text-sm">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Booking Ref</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">CSV Client</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Portal Client</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Claim Status</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Current VAT</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">New VAT</th>
                          </tr>
                        </thead>
                        <tbody>
                          {matchedRows.map((r) => (
                            <tr key={r.ref} className="border-t border-border">
                              <td className="py-2 px-3 font-mono text-xs">{r.ref}</td>
                              <td className="py-2 px-3">{r.csvClient}</td>
                              <td className="py-2 px-3">{r.bookingClient ?? "—"}</td>
                              <td className="py-2 px-3 capitalize">
                                <Badge variant="outline" className="text-xs">
                                  {r.claimStatus ?? "—"}
                                </Badge>
                              </td>
                              <td className="py-2 px-3 text-muted-foreground">
                                {r.currentVat !== null ? `£${r.currentVat.toFixed(2)}` : "—"}
                              </td>
                              <td className="py-2 px-3 font-semibold text-emerald-600">
                                £{r.vat.toFixed(2)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {(noBookingRows.length > 0 || noClaimRows.length > 0) && (
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Unmatched — will be skipped</p>
                    <div className="portal-panel portal-table-scroll rounded-md border border-border overflow-x-auto">
                      <table className="w-full min-w-[48rem] text-sm">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Booking Ref</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">CSV Client</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">VAT</th>
                            <th className="py-2 px-3 text-left font-medium text-muted-foreground">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...noBookingRows, ...noClaimRows].map((r) => (
                            <tr key={r.ref} className="border-t border-border">
                              <td className="py-2 px-3 font-mono text-xs">{r.ref}</td>
                              <td className="py-2 px-3">{r.csvClient}</td>
                              <td className="py-2 px-3">£{r.vat.toFixed(2)}</td>
                              <td className="py-2 px-3">
                                <span className={`text-xs font-medium ${r.status === "no_booking" ? "text-red-500" : "text-amber-500"}`}>
                                  {r.status === "no_booking" ? "Booking not found in portal" : "No commission claim on this booking"}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="portal-action-row flex-col items-stretch pt-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => { setVatImportOpen(false); setVatPreviewRows([]); setVatCsvRows([]); }}>
              Cancel
            </Button>
            {matchedRows.length > 0 && (
              <Button
                onClick={handleApplyVat}
                disabled={applyVatMutation.isPending || vatApplying}
                className="bg-[#25736F] hover:bg-[#1D5C59] text-white font-semibold gap-2"
              >
                {applyVatMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCheck className="h-4 w-4" />
                )}
                Apply VAT to {matchedRows.length} claim{matchedRows.length !== 1 ? "s" : ""}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
