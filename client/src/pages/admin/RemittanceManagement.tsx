import React, { useEffect, useState, useRef, useCallback } from "react";
import { trpc } from "@/lib/trpc";
import { paymentSummaryVat } from "@/lib/remittance-payment-summary";
import { remittanceExceptionLabel, summarizeRemittanceConfirmation, type RemittanceConfirmationResult } from "@/lib/remittance-confirmation-result";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Upload,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Send,
  Trash2,
  Search,
  ClipboardCheck,
} from "lucide-react";

// ─── CSV Helpers ──────────────────────────────────────────────────────────────

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
  return lines.slice(1).map((line) => {
    const values = line.match(/(".*?"|[^,]+|(?<=,)(?=,)|(?<=,)$|^(?=,))/g) ?? line.split(",");
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = (values[i] ?? "").trim().replace(/^"|"$/g, "");
    });
    return row;
  });
}

function exportToCsv(filename: string, rows: Record<string, string>[]) {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const csv = [
    headers.join(","),
    ...rows.map((r) =>
      headers.map((h) => `"${(r[h] ?? "").replace(/"/g, '""')}"`).join(",")
    ),
  ].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function fmt(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = parseFloat(String(v));
  if (isNaN(n)) return String(v);
  return `£${n.toFixed(2)}`;
}

// Refresh the actual query namespaces after remittance preparation or payment confirmation.
function invalidateRemittanceAndClaims(utils: ReturnType<typeof trpc.useUtils>) {
  void Promise.all([
    utils.remittance.getBatches.invalidate(),
    utils.remittance.getJaninesView.invalidate(),
    utils.remittance.getAgentView.invalidate(),
    utils.remittance.getNeedsReview.invalidate(),
    utils.remittance.getPushedLines.invalidate(),
    utils.remittance.getMyRemittances.invalidate(),
    utils.commissionClaims.all.invalidate(),
    utils.commissionClaims.myCommissions.invalidate(),
    utils.commissionClaims.myTimeline.invalidate(),
    utils.bookings.byId.invalidate(),
    utils.bookings.all.invalidate(),
    utils.bookings.pipelineHistory.invalidate(),
  ]).catch(() => toast.warning("Saved. Refresh the page if the latest status is not visible."));
}

type PaymentResultOwner = { actorId: number | null; batchId: number | undefined; generation: number };

function PaymentPushResult({ result }: { result: RemittanceConfirmationResult }) {
  const summary = summarizeRemittanceConfirmation(result);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [result]);
  const pageSize = 25;
  const totalPages = Math.max(1, Math.ceil(summary.exceptions.length / pageSize));
  const detailLines = summary.exceptions.slice((page - 1) * pageSize, page * pageSize);
  return (
    <section aria-label="Latest payment confirmation result" className="portal-panel min-w-0 space-y-3 p-4 lg:col-span-2">
      <h2 className="text-sm font-semibold">Latest confirmation for this batch</h2>
      <p className="text-sm font-medium" role="status">{summary.toastText}</p>
      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {[
          ["Newly published", result.pushed],
          ["Newly Paid (including remittance-created records)", result.paidCount],
          ["Existing Paid published for the first time", result.alreadyPaidCount],
          ["Already published — unchanged", summary.alreadyPublishedCount],
          ["Need attention", summary.attentionCount],
        ].map(([label, count]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-medium">{count}</dd></div>)}
      </dl>
      <p className="text-xs text-muted-foreground">Publication counts are from this confirmation only. Already-published lines are unchanged; no payment or notification is repeated.</p>
      {summary.groups.length > 0 && <ul aria-label="Issues grouped by reason" className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
        {summary.groups.map(([label, count]) => <li key={label}>{label}: <strong>{count}</strong></li>)}
      </ul>}
      {summary.exceptions.length > 0 && (
        <details onToggle={event => setDetailsOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-sm font-medium">View line and booking details ({summary.exceptions.length})</summary>
          {detailsOpen && <div className="mt-2 space-y-2">
            <div aria-label="Payment confirmation exception details" className="max-h-64 overflow-y-auto overscroll-contain rounded border p-3">
              <ul className="space-y-2 text-xs">
                {detailLines.map((line, index) => <li key={`${line.lineId}-${index}`} className="break-words">
                  <strong>Line {line.lineId}</strong> · {line.bookingId === null ? "Booking not linked" : `Booking ${line.bookingId}`} — {remittanceExceptionLabel(line.reason)}
                </li>)}
              </ul>
            </div>
            {totalPages > 1 && <div className="portal-action-row flex-wrap items-center text-xs">
              <Button size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous issues</Button>
              <span>Page {page} of {totalPages} · {pageSize} issues per page</span>
              <Button size="sm" variant="outline" disabled={page === totalPages} onClick={() => setPage(value => value + 1)}>Next issues</Button>
            </div>}
          </div>}
        </details>
      )}
    </section>
  );
}

function PaymentPushConfirmation({
  open, onOpenChange, batchId, batchName, owner, ownsResult, onResult,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  batchId?: number;
  batchName?: string;
  owner: PaymentResultOwner;
  ownsResult: (owner: PaymentResultOwner) => boolean;
  onResult: (owner: PaymentResultOwner, result: RemittanceConfirmationResult) => void;
}) {
  const utils = trpc.useUtils();
  const submitting = useRef(false);
  const submittedOwner = useRef<PaymentResultOwner | null>(null);
  const pushMutation = trpc.remittance.pushToAgents.useMutation({
    retry: false,
    onSuccess: (data, input) => {
      const submitted = submittedOwner.current;
      if (!submitted || submitted.batchId !== input.batchId || !ownsResult(submitted)) return;
      const summary = summarizeRemittanceConfirmation(data);
      toast[summary.tone](summary.toastText);
      onResult(submitted, data);
      onOpenChange(false);
      invalidateRemittanceAndClaims(utils);
    },
    onError: (error) => {
      if (submittedOwner.current && ownsResult(submittedOwner.current)) toast.error(`Payment confirmation failed: ${error.message}`);
    },
    onSettled: () => { submitting.current = false; submittedOwner.current = null; },
  });
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pushMutation.isPending) onOpenChange(next); }}>
      <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
        <DialogHeader>
          <DialogTitle>Confirm payment &amp; push to agents{batchName ? ` — ${batchName}` : ""}</DialogTitle>
          <DialogDescription>Record a payment already made outside the portal; this action does not execute a bank transfer.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>Confirm only after payment to the agents has already been made outside the portal.</p>
          <p>This records staff confirmation of payment, publishes remittance details to agents, and marks verified matched bookings <strong className="text-foreground">Commission Paid</strong> regardless of their current pipeline stage.</p>
          <p>Existing commission records become Paid without agent acknowledgement. If no claim exists, the remittance creates an audited Paid record; no prior agent claim or receipt acknowledgement is required.</p>
          <p>No bank transfer is executed by this action. Uploading or exporting a remittance is not payment.</p>
          <p className="text-amber-700">Unmatched bookings, missing or wrong financial payees, unsupported currencies and conflicting links need attention. Already-published lines stay unchanged; this does not reconcile historical inconsistencies.</p>
        </div>
        <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
          <Button variant="outline" disabled={pushMutation.isPending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="bg-[#25736F] hover:bg-[#1D5C59] text-white" disabled={pushMutation.isPending || batchId === undefined}
            onClick={() => {
              if (batchId === undefined || submitting.current || pushMutation.isPending) return;
              submitting.current = true;
              submittedOwner.current = owner;
              pushMutation.mutate({ batchId });
            }}>
            <Send className="h-4 w-4 mr-2" />
            {pushMutation.isPending ? "Confirming…" : "Confirm payment & push to agents"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Upload Dialog ────────────────────────────────────────────────────────────

function UploadDialog({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [name, setName] = useState("");
  const [weekOf, setWeekOf] = useState(() => new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [fileName, setFileName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const uploadMutation = trpc.remittance.uploadBatch.useMutation({
    onSuccess: (data) => {
      toast.success(`Batch uploaded — ${data.totalLines} rows, ${data.matchedCount} matched, ${data.unmatchedCount} unmatched, ${data.processingFlagCount} need review. Uploading does not confirm payment.`);
      onSuccess();
      onClose();
      setRows([]);
      setFileName("");
      setName("");
    },
    onError: (e) => toast.error(`Upload failed: ${e.message}`),
  });

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    if (!name) setName(`Week of ${weekOf}`);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      setRows(parseCsv(text));
    };
    reader.readAsText(file);
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
        <DialogHeader>
          <DialogTitle>Upload Remittance CSV</DialogTitle>
        </DialogHeader>
        <div className="portal-form-grid grid-cols-1">
          <div>
            <Label>Batch Name</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Week of 14 Apr 2026"
            />
          </div>
          <div>
            <Label>Week Of</Label>
            <Input type="date" value={weekOf} onChange={(e) => setWeekOf(e.target.value)} />
          </div>
          <div>
            <Label>CSV File</Label>
            <div
              className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer hover:border-primary transition-colors"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="mx-auto h-8 w-8 text-muted-foreground mb-2" />
              {fileName ? (
                <p className="text-sm font-medium">{fileName}</p>
              ) : (
                <p className="text-sm text-muted-foreground">Click to select CSV (PTS or JLT Commissions format)</p>
              )}
              {rows.length > 0 && (
                <p className="text-xs text-green-600 mt-1">{rows.length} rows parsed</p>
              )}
            </div>
            <input ref={fileRef} type="file" accept=".csv" className="hidden" onChange={handleFile} />
          </div>
        </div>
        <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!name || !weekOf || rows.length === 0 || uploadMutation.isPending}
            onClick={() => uploadMutation.mutate({ name, weekOf, rows })}
          >
            {uploadMutation.isPending ? "Uploading…" : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Janine's View ────────────────────────────────────────────────────────────

function JaninesView({ batchId }: { batchId?: number }) {
  const { data: lines = [], isLoading } = trpc.remittance.getJaninesView.useQuery({ batchId }, { staleTime: 0 });
  const utils = trpc.useUtils();
  const [vatEditing, setVatEditing] = useState<Record<number, string>>({});
  const [showAll, setShowAll] = useState(false);
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const allDisplayLines = showAll ? lines : lines.filter((l) => !(l as any).pushedToAgent);
  const totalPages = Math.max(1, Math.ceil(allDisplayLines.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const displayLines = allDisplayLines.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  useEffect(() => {
    setPage(1);
  }, [batchId, showAll]);
  const updateVatMutation = trpc.remittance.updateLineVat.useMutation({
    onSuccess: () => utils.remittance.getJaninesView.invalidate(),
    onError: (e) => toast.error(`VAT update failed: ${e.message}`),
  });
  const handleVatBlur = (lineId: number) => {
    const val = vatEditing[lineId];
    if (val === undefined) return;
    const parsed = val === '' ? null : parseFloat(val);
    if (val !== '' && isNaN(parsed as number)) return;
    updateVatMutation.mutate({ lineId, vat: parsed });
  };

  const exportJanines = () => {
    const rows = allDisplayLines.map((l) => ({
      "Batch": l.batchName,
      "Week Of": l.weekOf ? new Date(l.weekOf).toLocaleDateString("en-GB") : "",
      "Client": l.clientName,
      "Booking Reference": l.ptsRef,
      "Return Date": l.returnDate ?? "",
      "PAX": String(l.pax ?? ""),
      "Currency": l.currency ?? "GBP",
      "Total IN": fmt(l.totalIn),
      "Total OUT": fmt(l.totalOut),
      "SFI": fmt(l.sfi),
      "SAFI": fmt(l.safi),
      "PTRC": fmt(l.ptrc),
      "PTS Fee": fmt(l.pts),
      "VAT": fmt((l as any).vatFromPortal ?? l.vatFromPts),
      "Booking Type": (l as any).bookingType ?? "",
      "Remittance": l.remittance,
      "0.80": l.remit80 ?? "",
      "0.20": l.jlt20 ?? "",
      "Agent": l.agentName ?? "",
      "Agent Email": l.agentEmail ?? "",
      "Matched": l.isMatched ? "Yes" : "No",
      "Notes": l.adminNotes ?? "",
    }));
    // Add totals row
    const sumField = (field: (l: typeof lines[0]) => string | number | null | undefined) =>
      allDisplayLines.reduce((acc, l) => acc + (parseFloat(String(field(l) ?? 0)) || 0), 0);
    const totalsRow: Record<string, string> = {
      "Batch": "TOTALS",
      "Week Of": "",
      "Client": `${allDisplayLines.length} bookings`,
      "Booking Reference": "",
      "Return Date": "",
      "PAX": String(lines.reduce((acc, l) => acc + (Number(l.pax) || 0), 0)),
      "Currency": "",
      "Total IN": `£${sumField(l => l.totalIn).toFixed(2)}`,
      "Total OUT": `£${sumField(l => l.totalOut).toFixed(2)}`,
      "SFI": `£${sumField(l => l.sfi).toFixed(2)}`,
      "SAFI": `£${sumField(l => l.safi).toFixed(2)}`,
      "PTRC": `£${sumField(l => l.ptrc).toFixed(2)}`,
      "PTS Fee": `£${sumField(l => l.pts).toFixed(2)}`,
      "VAT": `£${sumField(l => (l as any).vatFromPortal ?? l.vatFromPts).toFixed(2)}`,
      "Booking Type": "",
      "Remittance": `£${sumField(l => parseFloat(String(l.remittance ?? 0).replace(/[^0-9.-]/g, ""))).toFixed(2)}`,
      "0.80": `£${sumField(l => parseFloat(String(l.remit80 ?? 0).replace(/[^0-9.-]/g, ""))).toFixed(2)}`,
      "0.20": `£${sumField(l => parseFloat(String(l.jlt20 ?? 0).replace(/[^0-9.-]/g, ""))).toFixed(2)}`,
      "Agent": "",
      "Agent Email": "",
      "Matched": "",
      "Notes": "",
    };
    exportToCsv("janines-view.csv", [...rows, totalsRow]);
  };

  if (isLoading) return <div className="py-8 text-center text-muted-foreground">Loading…</div>;

  const pushedCount = lines.filter((l) => (l as any).pushedToAgent).length;
  const unpushedCount = lines.length - pushedCount;

  return (
    <div>
      <div className="portal-page-header mb-4">
        <div className="portal-action-row flex-wrap items-center">
          <p className="text-sm text-muted-foreground">
            {showAll ? `${lines.length} rows (all)` : `${unpushedCount} unpushed`}
            {!showAll && pushedCount > 0 && (
              <span className="ml-1 text-muted-foreground/60">({pushedCount} pushed hidden)</span>
            )}
          </p>
          <button
            onClick={() => setShowAll((v) => !v)}
            className="text-xs px-2 py-1 rounded border border-border bg-muted hover:bg-muted/80 text-muted-foreground transition-colors"
          >
            {showAll ? "Hide pushed" : "Show all (inc. pushed)"}
          </button>
        </div>
        <Button size="sm" variant="outline" onClick={exportJanines}>
          <Download className="h-4 w-4 mr-2" />{showAll ? "Full Export" : "Export Unpushed"}
        </Button>
      </div>
      <div className="portal-panel portal-table-scroll rounded-md border overflow-x-auto">
        <Table className="min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>Status</TableHead>
              <TableHead>Batch</TableHead>
              <TableHead>Client</TableHead>
              <TableHead>PTS Ref</TableHead>
              <TableHead>Return</TableHead>
              <TableHead>PAX</TableHead>
              <TableHead>Currency</TableHead>
              <TableHead>Total IN</TableHead>
              <TableHead>Total OUT</TableHead>
              <TableHead>SFI</TableHead>
              <TableHead>SAFI</TableHead>
              <TableHead>PTRC</TableHead>
              <TableHead>PTS</TableHead>
              <TableHead>VAT</TableHead>
              <TableHead>Remittance</TableHead>
              <TableHead>80%</TableHead>
              <TableHead>20%</TableHead>
              <TableHead>Booking Type</TableHead>
              <TableHead>Agent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {displayLines.length === 0 && !isLoading && (
              <TableRow>
                <TableCell colSpan={19} className="text-center text-muted-foreground py-8">
                  {showAll ? "No data" : "All lines have been pushed to agents"}
                </TableCell>
              </TableRow>
            )}
            {displayLines.map((l) => (
                <TableRow key={l.id} className={!l.isMatched ? "bg-amber-50 dark:bg-amber-950/20" : ""}>
                <TableCell>
                  {l.isMatched ? (
                    <Badge variant="outline" className="text-green-600 border-green-300">Matched</Badge>
                  ) : (
                    <Badge variant="outline" className="text-amber-600 border-amber-300">
                      <AlertTriangle className="h-3 w-3 mr-1" />Unmatched
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-xs">{l.batchName}</TableCell>
                <TableCell className="font-medium">{l.clientName}</TableCell>
                <TableCell className="font-mono text-xs">{l.ptsRef}</TableCell>
                <TableCell className="text-xs">{l.returnDate ?? "—"}</TableCell>
                <TableCell className="text-xs">{l.pax ?? "—"}</TableCell>
                <TableCell className="text-xs">{l.currency ?? "GBP"}</TableCell>
                <TableCell className="text-xs">{fmt(l.totalIn)}</TableCell>
                <TableCell className="text-xs">{fmt(l.totalOut)}</TableCell>
                <TableCell className="text-xs">{fmt(l.sfi)}</TableCell>
                <TableCell className="text-xs">{fmt(l.safi)}</TableCell>
                <TableCell className="text-xs">{fmt(l.ptrc)}</TableCell>
                <TableCell className="text-xs">{fmt(l.pts)}</TableCell>
                <TableCell className="text-xs font-medium">
                  <input
                    aria-label={`VAT for ${l.clientName}`}
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={vatEditing[l.id] !== undefined ? vatEditing[l.id] : ((l as any).vatFromPortal != null ? Number((l as any).vatFromPortal).toFixed(2) : (l.vatFromPts != null ? Number(l.vatFromPts).toFixed(2) : ''))}
                    onChange={(e) => setVatEditing((prev) => ({ ...prev, [l.id]: e.target.value }))}
                    onBlur={() => handleVatBlur(l.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    className="w-24 h-7 px-2 text-sm border border-border rounded bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </TableCell>
                <TableCell className="font-medium">{fmt(l.remittance)}</TableCell>
                <TableCell className="text-green-700 dark:text-green-400">{fmt(l.remit80)}</TableCell>
                <TableCell className="text-blue-700 dark:text-blue-400">{fmt(l.jlt20)}</TableCell>
                <TableCell className="text-xs capitalize">{(l as any).bookingType ?? "—"}</TableCell>
                <TableCell className="text-xs">{l.agentName ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {allDisplayLines.length > pageSize && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground">
            Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, allDisplayLines.length)} of {allDisplayLines.length} rows
          </p>
          <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center">
            <Button size="sm" variant="outline" disabled={currentPage === 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
              Previous
            </Button>
            <span className="text-muted-foreground">Page {currentPage} of {totalPages}</span>
            <Button size="sm" variant="outline" disabled={currentPage === totalPages} onClick={() => setPage((value) => Math.min(totalPages, value + 1))}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Agent View ───────────────────────────────────────────────────────────────

function AgentView({ batchId, batchName, onPush }: { batchId?: number; batchName?: string; onPush: () => void }) {
  const { data: agents = [], isLoading } = trpc.remittance.getAgentView.useQuery({ batchId }, { staleTime: 0 });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  const exportAgentView = () => {
    const rows = agents.flatMap((a) =>
      a.lines.map((l: any) => ({
        "Agent": a.agentName,
        "Agent Email": a.agentEmail,
        "Batch": l.batchName,
        "Week Of": l.weekOf ? new Date(l.weekOf).toLocaleDateString("en-GB") : "",
        "Client": l.clientName,
        "PTS Ref": l.ptsRef,
        "Return Date": l.returnDate ?? "",
        "PAX": String(l.pax ?? ""),
        "Currency": l.currency ?? "GBP",
        "Total IN": fmt(l.totalIn),
        "Total OUT": fmt(l.totalOut),
        "SFI": fmt(l.sfi),
        "SAFI": fmt(l.safi),
        "PTRC": fmt(l.ptrc),
        "PTS Fee": fmt(l.pts),
        "VAT (deducted)": fmt((l as any).vatFromPortal ?? l.vatFromPts),
        "Net Remittance": (() => { const gross = parseFloat(String(l.remittance ?? 0).replace(/[^0-9.-]/g, '')); const vat = parseFloat(String((l as any).vatFromPortal ?? l.vatFromPts ?? 0).replace(/[^0-9.-]/g, '')); const net = gross - vat; return net > 0 ? net.toFixed(2) : (gross > 0 ? gross.toFixed(2) : ''); })(),
        "Agent 80%": l.remit80 ?? "",
        "Pushed": l.pushedToAgent ? "Yes" : "No",
      }))
    );
    exportToCsv(`agent-view${batchName ? `-${batchName}` : ""}.csv`, rows);
  };

  const exportPaymentSummary = () => {
    const rows = agents.map((a) => {
      const total = a.lines.reduce((sum: number, l: any) => {
        const v = parseFloat(String(l.remit80 ?? 0).replace(/[^0-9.-]/g, ""));
        return sum + (isNaN(v) ? 0 : v);
      }, 0);
      return {
        "Agent": a.agentName ?? "",
        "Agent Email": a.agentEmail ?? "",
        "Bank Account Name": (a as any).bankAccountName ?? "",
        "Sort Code": (a as any).bankSortCode ?? "",
        "Account Number": (a as any).bankAccountNumber ?? "",
        "Number of Claims": String(a.lines.length),
        "VAT (deducted)": paymentSummaryVat(a.lines),
        "Total to Pay (80%)": `£${total.toFixed(2)}`,
      };
    });
    // Add grand total row
    const grandTotal = agents.reduce((sum, a) =>
      sum + a.lines.reduce((s: number, l: any) => {
        const v = parseFloat(String(l.remit80 ?? 0).replace(/[^0-9.-]/g, ""));
        return s + (isNaN(v) ? 0 : v);
      }, 0), 0);
    const totalClaims = agents.reduce((sum, a) => sum + a.lines.length, 0);
    rows.push({
      "Agent": "TOTAL",
      "Agent Email": "",
      "Bank Account Name": "",
      "Sort Code": "",
      "Account Number": "",
      "Number of Claims": String(totalClaims),
      "VAT (deducted)": paymentSummaryVat(agents.flatMap((a) => a.lines)),
      "Total to Pay (80%)": `£${grandTotal.toFixed(2)}`,
    });
    exportToCsv(`payment-summary${batchName ? `-${batchName}` : ""}.csv`, rows);
  };

  if (isLoading) return <div className="py-8 text-center text-muted-foreground">Loading…</div>;

  const unpushedCount = agents.reduce(
    (sum, a) => sum + a.lines.filter((l: any) => !l.pushedToAgent).length,
    0
  );

  return (
    <div>
      <div className="portal-page-header mb-4">
        <p className="text-sm text-muted-foreground">{agents.length} agents</p>
        <div className="portal-action-row flex-col items-stretch sm:flex-row">
          {unpushedCount > 0 && (
            <Button
              size="sm"
              onClick={onPush}
              disabled={batchId === undefined}
              title={batchId === undefined ? "Select a batch to push" : undefined}
            >
              <Send className="h-4 w-4 mr-2" />
              {`Push to Agents (${unpushedCount})`}
            </Button>
          )}
          {unpushedCount === 0 && agents.length > 0 && (
            <Badge variant="outline" className="text-green-600 border-green-300 flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" />All pushed
            </Badge>
          )}
          <Button size="sm" variant="outline" onClick={exportPaymentSummary} title="One row per agent showing recorded VAT deducted and total to pay">
            <Download className="h-4 w-4 mr-2" />Payment Summary
          </Button>
          <Button size="sm" variant="outline" onClick={exportAgentView}>
            <Download className="h-4 w-4 mr-2" />Export CSV
          </Button>
        </div>
      </div>
      <div className="space-y-2">
        {agents.length === 0 && (
          <div className="text-center text-muted-foreground py-8">No matched lines</div>
        )}
        {agents.map((agent) => {
          const key = agent.agentEmail || agent.agentName;
          const isOpen = expanded.has(key);
          const unpushed = agent.lines.filter((l: any) => !l.pushedToAgent).length;
          return (
            <Card key={key} className="portal-panel overflow-hidden">
              <div
                className="portal-page-header p-4 cursor-pointer hover:bg-muted/50"
                onClick={() => toggle(key)}
              >
                <div className="portal-action-row flex-wrap items-center">
                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  <div>
                    <p className="font-medium">{agent.agentName}</p>
                    <p className="text-xs text-muted-foreground">{agent.agentEmail}</p>
                  </div>
                </div>
                <div className="portal-action-row flex-wrap items-center">
                  {unpushed > 0 && (
                    <Badge variant="outline" className="text-amber-600 border-amber-300">
                      {unpushed} unpushed
                    </Badge>
                  )}
                  <span className="font-semibold text-green-700 dark:text-green-400">
                    {fmt(agent.totalRemit80)} total
                  </span>
                  <Badge variant="secondary">{agent.lines.length} bookings</Badge>
                </div>
              </div>
              {isOpen && (
                <div className="portal-table-scroll border-t">
                  <Table className="min-w-[48rem]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Client</TableHead>
                        <TableHead>PTS Ref</TableHead>
                        <TableHead>Return</TableHead>
                        <TableHead>Batch</TableHead>
                        <TableHead>Currency</TableHead>
                        <TableHead>Total IN</TableHead>
                        <TableHead>Total OUT</TableHead>
                        <TableHead>SFI</TableHead>
                        <TableHead>SAFI</TableHead>
                        <TableHead>PTRC</TableHead>
                        <TableHead>PTS</TableHead>
                        <TableHead className="text-amber-600">VAT (deducted)</TableHead>
                        <TableHead>Net Remittance</TableHead>
                        <TableHead>Agent 80%</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {agent.lines.map((l: any) => (
                        <TableRow key={l.id}>
                          <TableCell className="font-medium">{l.clientName}</TableCell>
                          <TableCell className="font-mono text-xs">{l.ptsRef}</TableCell>
                          <TableCell className="text-xs">{l.returnDate ?? "—"}</TableCell>
                          <TableCell className="text-xs">{l.batchName}</TableCell>
                          <TableCell className="text-xs">{l.currency ?? "GBP"}</TableCell>
                          <TableCell className="text-xs">{fmt(l.totalIn)}</TableCell>
                          <TableCell className="text-xs">{fmt(l.totalOut)}</TableCell>
                          <TableCell className="text-xs">{fmt(l.sfi)}</TableCell>
                          <TableCell className="text-xs">{fmt(l.safi)}</TableCell>
                          <TableCell className="text-xs">{fmt(l.ptrc)}</TableCell>
                          <TableCell className="text-xs">{fmt(l.pts)}</TableCell>
                          <TableCell className="text-xs font-medium text-amber-600">
                            {(l.vatFromPortal ?? l.vatFromPts) ? `−${fmt(l.vatFromPortal ?? l.vatFromPts)}` : <span className="text-muted-foreground text-xs">—</span>}
                          </TableCell>
                          <TableCell>{(() => { const gross = parseFloat(String(l.remittance ?? 0).replace(/[^0-9.-]/g, '')); const vat = parseFloat(String(l.vatFromPortal ?? l.vatFromPts ?? 0).replace(/[^0-9.-]/g, '')); const net = gross - vat; return net > 0 ? `£${net.toFixed(2)}` : (gross > 0 ? `£${gross.toFixed(2)}` : '—'); })()}</TableCell>
                          <TableCell className="text-green-700 dark:text-green-400 font-semibold">
                            {fmt(l.remit80)}
                          </TableCell>
                          <TableCell>
                            {l.pushedToAgent ? (
                              <Badge variant="outline" className="text-green-600 border-green-300">
                                <CheckCircle2 className="h-3 w-3 mr-1" />Pushed
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-muted-foreground">Pending</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

// ─── Pushed to agents ─────────────────────────────────────────────────────────

function PushedLinesView({ batchId }: { batchId?: number }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const { data, isLoading, isFetching } = trpc.remittance.getPushedLines.useQuery(
    { batchId, search: search.trim() || undefined, page, pageSize },
    { staleTime: 0 },
  );

  useEffect(() => {
    setPage(1);
  }, [batchId, search]);

  const lines = data?.lines ?? [];
  const total = data?.total ?? 0;
  const currentPage = data?.page ?? page;
  const totalPages = data?.totalPages ?? 1;

  return (
    <div className="min-w-0 space-y-4">
      <div className="portal-page-header">
        <div>
          <p className="font-medium">Pushed remittance history</p>
          <p className="text-sm text-muted-foreground">
            {total.toLocaleString()} remittance line{total === 1 ? "" : "s"} sent to agents
          </p>
        </div>
        <div className="relative w-full sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search client name or PTS reference…"
            className="pl-9"
            aria-label="Search pushed remittances by client name or PTS reference"
          />
        </div>
      </div>

      <div className="portal-panel portal-table-scroll rounded-md border overflow-x-auto">
        <Table className="min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>PTS Ref</TableHead>
              <TableHead>Agent</TableHead>
              <TableHead>Batch</TableHead>
              <TableHead>Agent 80%</TableHead>
              <TableHead>Pushed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">Loading pushed remittances…</TableCell>
              </TableRow>
            ) : lines.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  {search ? "No pushed remittances match that client name or PTS reference." : "No remittances have been pushed to agents yet."}
                </TableCell>
              </TableRow>
            ) : (
              lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="font-medium">{line.clientName}</TableCell>
                  <TableCell className="font-mono text-xs">{line.ptsRef}</TableCell>
                  <TableCell className="text-sm">{line.agentName ?? "—"}</TableCell>
                  <TableCell className="text-xs">{line.batchName ?? "—"}</TableCell>
                  <TableCell className="font-semibold text-green-700 dark:text-green-400">{fmt(line.remit80)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {line.pushedAt ? new Date(line.pushedAt).toLocaleString("en-GB") : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {total > 0 && (
        <div className="flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>
            Showing {((currentPage - 1) * pageSize) + 1}–{Math.min(currentPage * pageSize, total)} of {total.toLocaleString()}
            {isFetching && " · Updating…"}
          </span>
          <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center">
            <Button size="sm" variant="outline" onClick={() => setPage((value) => Math.max(1, value - 1))} disabled={currentPage <= 1 || isFetching}>
              Previous
            </Button>
            <span>Page {currentPage} of {totalPages}</span>
            <Button size="sm" variant="outline" onClick={() => setPage((value) => Math.min(totalPages, value + 1))} disabled={currentPage >= totalPages || isFetching}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Needs Review Panel ──────────────────────────────────────────────────────

function NeedsReviewPanel({ batchId }: { batchId?: number }) {
  const { data: lines = [], isLoading } = trpc.remittance.getNeedsReview.useQuery({ batchId });
  const utils = trpc.useUtils();

  const approveMutation = trpc.remittance.approveProcessingClaim.useMutation({
    onSuccess: () => {
      toast.success("PTS preparation reviewed. Any existing Paid status is preserved; this does not confirm payout.");
      invalidateRemittanceAndClaims(utils);
    },
    onError: (e) => toast.error(`Approval failed: ${e.message}`),
  });

  if (isLoading) return <div className="py-8 text-center text-muted-foreground">Loading…</div>;

  if (lines.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <CheckCircle2 className="h-12 w-12 text-green-500 mb-3" />
        <p className="font-medium">No items need review</p>
        <p className="text-sm text-muted-foreground">
          No processing claims are flagged for review in this view. This does not confirm payment or resolve other holds.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 p-3 bg-orange-50 dark:bg-orange-950/20 border border-orange-200 dark:border-orange-800 rounded-lg flex items-start gap-2">
        <AlertTriangle className="h-4 w-4 text-orange-600 flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-orange-700 dark:text-orange-400">
            {lines.length} booking{lines.length !== 1 ? "s" : ""} matched on PTS remittance but commission is still in Processing
          </p>
          <p className="text-xs text-orange-600 dark:text-orange-500 mt-1">
            Review the PTS preparation for each booking before approving it.
            Approve moves the claim to Awaiting Payment; it does not confirm that payout has been made.
          </p>
        </div>
      </div>
      <div className="portal-panel portal-table-scroll rounded-md border overflow-x-auto">
        <Table className="min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>PTS Ref</TableHead>
              <TableHead>Agent</TableHead>
              <TableHead>Batch</TableHead>
              <TableHead>Remittance</TableHead>
              <TableHead>80%</TableHead>
              <TableHead>Claim Type</TableHead>
              <TableHead>Claim Status</TableHead>
              <TableHead>Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id} className="bg-orange-50/50 dark:bg-orange-950/10">
                <TableCell className="font-medium">{l.clientName}</TableCell>
                <TableCell className="font-mono text-xs text-orange-700">{l.ptsRef}</TableCell>
                <TableCell className="text-xs">{l.agentName ?? "—"}</TableCell>
                <TableCell className="text-xs">{l.batchName}</TableCell>
                <TableCell>{fmt(l.remittance)}</TableCell>
                <TableCell className="text-green-700 dark:text-green-400 font-semibold">{fmt(l.remit80)}</TableCell>
                <TableCell className="text-xs capitalize">{(l as any).claim?.bookingType ?? "—"}</TableCell>
                <TableCell>
                  <Badge variant="outline" className="text-orange-600 border-orange-300">
                    Processing
                  </Badge>
                </TableCell>
                <TableCell>
                  <Button
                    size="sm"
                    onClick={() => approveMutation.mutate({ lineId: l.id })}
                    disabled={approveMutation.isPending}
                  >
                    <ClipboardCheck className="h-3 w-3 mr-1" />
                    Approve
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// ─── Unmatched Panel ──────────────────────────────────────────────────────────

function UnmatchedPanel({ batchId }: { batchId?: number }) {
  const { data: allLines = [] } = trpc.remittance.getJaninesView.useQuery({ batchId });
  const unmatched = allLines.filter((l) => !l.isMatched);
  const [matchingId, setMatchingId] = useState<number | null>(null);
  const [searchRef, setSearchRef] = useState("");
  const utils = trpc.useUtils();

  const matchMutation = trpc.remittance.matchLine.useMutation({
    onSuccess: (data) => {
      toast.success(`Line matched — ${data.needsReview ? "1 claim needs review in Needs Review" : "0 processing claims need review"}. Matching does not confirm payment.`);
      setMatchingId(null);
      setSearchRef("");
      invalidateRemittanceAndClaims(utils);
    },
    onError: (e) => toast.error(`Match failed: ${e.message}`),
  });

  const { data: searchResults = [] } = trpc.bookings.quickSearch.useQuery(
    { query: searchRef },
    { enabled: searchRef.length >= 3 }
  );

  if (unmatched.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <CheckCircle2 className="h-12 w-12 text-green-500 mb-3" />
        <p className="font-medium">All rows matched</p>
        <p className="text-sm text-muted-foreground">No unmatched PTS references in this batch</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0" />
        <p className="text-sm text-amber-700 dark:text-amber-400">
          {unmatched.length} row{unmatched.length !== 1 ? "s" : ""} could not be matched to a booking by PTS reference.
          Manually match them below before exporting or pushing to agents.
        </p>
      </div>
      <div className="portal-panel portal-table-scroll rounded-md border overflow-x-auto">
        <Table className="min-w-[48rem]">
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>PTS Ref</TableHead>
              <TableHead>Return Date</TableHead>
              <TableHead>Remittance</TableHead>
              <TableHead>80%</TableHead>
              <TableHead>Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {unmatched.map((l) => (
              <TableRow key={l.id} className="bg-amber-50/50 dark:bg-amber-950/10">
                <TableCell className="font-medium">{l.clientName}</TableCell>
                <TableCell className="font-mono text-xs text-amber-700">{l.ptsRef}</TableCell>
                <TableCell className="text-xs">{l.returnDate ?? "—"}</TableCell>
                <TableCell>{fmt(l.remittance)}</TableCell>
                <TableCell>{fmt(l.remit80)}</TableCell>
                <TableCell>
                  <Button size="sm" variant="outline" onClick={() => setMatchingId(l.id)}>
                    <Search className="h-3 w-3 mr-1" />Match
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Match dialog */}
      <Dialog open={matchingId !== null} onOpenChange={() => setMatchingId(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-md">
          <DialogHeader>
            <DialogTitle>Match to Booking</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Search for the booking by client name, PTS ref, or booking ID.
            </p>
            <Label htmlFor="remittance-match-search" className="text-sm">Search bookings</Label>
            <Input
              id="remittance-match-search"
              aria-label="Search bookings to match remittance"
              placeholder="Search bookings…"
              value={searchRef}
              onChange={(e) => setSearchRef(e.target.value)}
            />
            {searchResults.length > 0 && (
              <div className="border rounded-md max-h-48 overflow-y-auto">
                {searchResults.map((b: any) => (
                  <div
                    key={b.id}
                    className="p-3 hover:bg-muted cursor-pointer border-b last:border-0"
                    onClick={() =>
                      matchingId !== null &&
                      matchMutation.mutate({ lineId: matchingId, bookingId: b.id })
                    }
                  >
                    <p className="font-medium text-sm">{b.clientName}</p>
                    <p className="text-xs text-muted-foreground">
                      #{b.id} · PTS: {b.ptsRef ?? "—"} · Agent: {b.agentName ?? "—"}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter className="portal-action-row flex-col items-stretch sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setMatchingId(null)}>Cancel</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Needs Review Badge wrapper ──────────────────────────────────────────────

function NeedsReviewBadge({
  batchId,
  children,
}: {
  batchId?: number;
  children: (count: number) => React.ReactNode;
}) {
  const { data: lines = [] } = trpc.remittance.getNeedsReview.useQuery({ batchId });
  return <>{children(lines.length)}</>;
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function RemittanceManagement() {
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedBatchId, setSelectedBatchId] = useState<number | undefined>(undefined);
  const [latestPaymentResult, setLatestPaymentResult] = useState<{ owner: PaymentResultOwner; result: RemittanceConfirmationResult } | null>(null);
  // Use the existing auth read, not a storage snapshot or a new permission rule.
  const { data: actor } = trpc.auth.me.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const actorId = actor?.id ?? null;
  const currentOwner = useRef<PaymentResultOwner>({ actorId, batchId: selectedBatchId, generation: 0 });
  if (currentOwner.current.actorId !== actorId || currentOwner.current.batchId !== selectedBatchId) {
    currentOwner.current = { actorId, batchId: selectedBatchId, generation: currentOwner.current.generation + 1 };
  }
  const owner = currentOwner.current;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const ownsResult = useCallback((submitted: PaymentResultOwner) => mounted.current && currentOwner.current === submitted, []);
  const receivePaymentResult = useCallback((submitted: PaymentResultOwner, result: RemittanceConfirmationResult) => {
    if (ownsResult(submitted)) setLatestPaymentResult({ owner: submitted, result });
  }, [ownsResult]);
  const [activeTab, setActiveTab] = useState("janines");
  const utils = trpc.useUtils();

  const { data: batches = [], isLoading: batchesLoading } = trpc.remittance.getBatches.useQuery();

  const [paymentPushOpen, setPaymentPushOpen] = useState(false);
  useEffect(() => {
    setLatestPaymentResult(null);
    setPaymentPushOpen(false);
  }, [owner]);
  const deleteMutation = trpc.remittance.deleteBatch.useMutation({
    onSuccess: () => {
      toast.success("Batch deleted");
      setSelectedBatchId(undefined);
      utils.remittance.getBatches.invalidate();
      utils.remittance.getJaninesView.invalidate();
      utils.remittance.getAgentView.invalidate();
    },
    onError: (e) => toast.error(`Delete failed: ${e.message}`),
  });

  const selectedBatch = batches.find((b) => b.id === selectedBatchId);

  return (
    <div className="portal-page portal-v2-page space-y-6 p-4 sm:p-6">
      <div className="portal-page-header">
        <div>
          <h1 className="text-2xl font-bold">PTS Remittance</h1>
          <p className="text-muted-foreground text-sm">
            Upload weekly PTS remittance CSVs, match to bookings, and push to agents.
          </p>
        </div>
        <div className="portal-action-row flex-col items-stretch sm:flex-row sm:items-center">
          <Button className="bg-[#25736F] hover:bg-[#1D5C59] text-white" disabled={selectedBatchId === undefined} onClick={() => setPaymentPushOpen(true)} title={selectedBatchId === undefined ? "Select a batch before confirming payment" : undefined}>
            <Send className="h-4 w-4 mr-2" />Confirm payment &amp; push to agents
          </Button>
          <Button variant="outline" onClick={() => setActiveTab("pushed")}>
            <Search className="h-4 w-4 mr-2" />Search pushed history
          </Button>
          <Button onClick={() => setUploadOpen(true)}>
            <Upload className="h-4 w-4 mr-2" />Upload Remittance
          </Button>
        </div>
      </div>

      <div className="portal-v2-workspace portal-v2-workspace-single portal-list-full-width remittance-management-workspace grid min-w-0 gap-6">
      <section aria-label="Remittance batch context" className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
      {/* Batch selector */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Batches</CardTitle>
        </CardHeader>
        <CardContent>
          {batchesLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : batches.length === 0 ? (
            <p className="text-sm text-muted-foreground">No batches uploaded yet.</p>
          ) : (
            <div className="space-y-2">
              <div className="portal-action-row flex-wrap items-center">
                <Select
                  value={selectedBatchId ? String(selectedBatchId) : "all"}
                  onValueChange={(v) =>
                    setSelectedBatchId(v === "all" ? undefined : parseInt(v))
                  }
                >
                  <Label className="text-sm">Select batch</Label>
                  <SelectTrigger aria-label="Select remittance batch" className="w-full max-w-full sm:w-80">
                    <SelectValue placeholder="All batches" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All batches</SelectItem>
                    {batches.map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>
                        {b.name} — {new Date(b.weekOf).toLocaleDateString("en-GB")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedBatch && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      onClick={() => {
                        if (confirm(`Delete batch "${selectedBatch.name}"? This cannot be undone.`)) {
                          deleteMutation.mutate({ batchId: selectedBatch.id });
                        }
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
              {selectedBatch && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <span>
                    <span className="text-muted-foreground">Total:</span>{" "}
                    <span className="font-medium">£{parseFloat(String(selectedBatch.totalRemittance)).toFixed(2)}</span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">Lines:</span>{" "}
                    <span className="font-medium">{selectedBatch.totalLines}</span>
                  </span>
                  <span className="text-green-600">
                    ✓ {selectedBatch.matchedLines} matched
                  </span>
                  {selectedBatch.unmatchedLines > 0 && (
                    <span className="text-amber-600">
                      ⚠ {selectedBatch.unmatchedLines} unmatched
                    </span>
                  )}
                  {selectedBatch.pushedToAgentsAt && (
                    <span className="text-blue-600">
                      Pushed {new Date(selectedBatch.pushedToAgentsAt).toLocaleDateString("en-GB")}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

        <section className="portal-panel self-start p-4 space-y-2">
          <h2 className="text-sm font-semibold">Separate workflow steps</h2>
          <p className="text-xs text-muted-foreground">Match references and review claims in the working views. Upload and export prepare remittance information; neither confirms payment.</p>
          <p className="text-xs text-muted-foreground">After payment has already been made, use Confirm payment &amp; push to agents. Verified matched bookings become Commission Paid regardless of pipeline stage. Commission records become Paid without agent acknowledgement; a missing claim is created from the remittance. Genuine matching, payee or linkage issues need attention.</p>
        </section>
        {latestPaymentResult?.owner === owner && <PaymentPushResult key={owner.generation} result={latestPaymentResult.result} />}
      </section>
      <section aria-label="Remittance working views" className="portal-v2-main min-w-0 space-y-4">
        <h2 className="text-lg font-semibold">Review & distribution workspace</h2>
      {/* Views */}
      <NeedsReviewBadge batchId={selectedBatchId}>
        {(reviewCount) => (
          <Tabs className="min-w-0" value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="w-full flex-wrap h-auto justify-start gap-1">
              <TabsTrigger value="janines">Janine's View</TabsTrigger>
              <TabsTrigger value="agents">Agent View</TabsTrigger>
              <TabsTrigger value="pushed">Pushed history</TabsTrigger>
              <TabsTrigger value="review" className="relative">
                Needs Review
                {reviewCount > 0 && (
                  <Badge className="ml-2 bg-orange-500 text-white text-xs">
                    {reviewCount}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="unmatched">
                Unmatched
                {selectedBatch?.unmatchedLines ? (
                  <Badge className="ml-2 bg-amber-500 text-white text-xs">
                    {selectedBatch.unmatchedLines}
                  </Badge>
                ) : null}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="janines" className="min-w-0 mt-4">
              <JaninesView batchId={selectedBatchId} />
            </TabsContent>
            <TabsContent value="agents" className="min-w-0 mt-4">
              <AgentView batchId={selectedBatchId} batchName={selectedBatch?.name} onPush={() => setPaymentPushOpen(true)} />
            </TabsContent>
            <TabsContent value="pushed" className="min-w-0 mt-4">
              <PushedLinesView batchId={selectedBatchId} />
            </TabsContent>
            <TabsContent value="review" className="min-w-0 mt-4">
              <NeedsReviewPanel batchId={selectedBatchId} />
            </TabsContent>
            <TabsContent value="unmatched" className="min-w-0 mt-4">
              <UnmatchedPanel batchId={selectedBatchId} />
            </TabsContent>
          </Tabs>
        )}
      </NeedsReviewBadge>

      </section>
      </div>

      <UploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onSuccess={() => {
          invalidateRemittanceAndClaims(utils);
        }}
      />

      <PaymentPushConfirmation key={owner.generation} open={paymentPushOpen} onOpenChange={setPaymentPushOpen} batchId={selectedBatchId} batchName={selectedBatch?.name} owner={owner} ownsResult={ownsResult} onResult={receivePaymentResult} />
    </div>
  );
}
