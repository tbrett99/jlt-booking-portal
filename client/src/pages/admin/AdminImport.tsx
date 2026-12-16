import { useState, useRef, useCallback, useEffect } from "react";
import CsvParserWorker from "@/workers/csvParser.worker?worker";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  Upload, Users, Send, CheckCircle2, XCircle, AlertTriangle,
  FileText, UserPlus, Mail, Search, ChevronDown, ChevronUp, ChevronsUpDown, Check
} from "lucide-react";

// ── Types ────────────────────────────────────────────────────────────────────

interface AgentRow {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

interface CsvBookingRow {
  opportunityName: string;
  clientName: string;
  agentToken: string; // Contact Name from CSV (agent full name)
  closeDate: string;
  amount: string;
  stage: string;
  ptsRef: string;
  topdogRef: string;
  twoTNumber: string;
  finalSupplierPaymentDate: string;
  reimbursementsRequired: boolean;
}

interface MappedBooking extends CsvBookingRow {
  agentId: number | null;
  agentName: string;
}

// ── Stage mapping from GHL pipeline stages → portal stages ──────────────────

const STAGE_MAP: Record<string, string> = {
  // Direct matches
  "Added to PTS": "Added to PTS",
  "New Booking": "New Booking",
  "Query": "Query",
  "Cancelled": "Cancelled",
  "Holding Account": "Holding Accounts",
  "Holding Accounts": "Holding Accounts",
  // GHL-specific names → portal names
  "Comms Claimable": "Commission Claimable",
  "Comms Claimed": "Commission Claimed",
  "Commission Claimable": "Commission Claimable",
  "Commission Claimed": "Commission Claimed",
  "DPs": "DP",
  "DP": "DP",
  "Not on TD": "Incomplete Booking",
  "Not on Topdog": "Incomplete Booking",
  "T/O Package": "New Booking",
  "Creating own PTS file": "New Booking",
  "Urgent/Reimb.": "Urgent/Reimb",
  "Urgent/Reimb": "Urgent/Reimb",
  "Reimb. Docs Missing": "Reimb Docs Missing",
  "Reimb Docs Missing": "Reimb Docs Missing",
  // Salesforce legacy names
  "Closed Won": "Added to PTS",
  "Proposal/Price Quote": "New Booking",
  "Needs Analysis": "New Booking",
  "Perception Analysis": "New Booking",
  "Value Proposition": "New Booking",
  "Id. Decision Makers": "New Booking",
  "Qualification": "New Booking",
  "Closed Lost": "Cancelled",
};

function mapStage(raw: string): string {
  return STAGE_MAP[raw.trim()] ?? "New Booking";
}

/// ── CSV parser (RFC 4180 compliant — handles multi-line quoted fields) ────────
function parseCsv(text: string): Record<string, string>[] {
  // Tokenise the entire file character by character so embedded newlines
  // inside quoted fields do not break row boundaries.
  const tokens: string[][] = [[]];
  let current = "";
  let inQuotes = false;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        // Peek ahead: "" is an escaped quote inside a quoted field
        if (i + 1 < n && text[i + 1] === '"') { current += '"'; i++; }
        else { inQuotes = false; }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        tokens[tokens.length - 1].push(current);
        current = "";
      } else if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) {
        if (ch === '\r') i++; // skip the \n of \r\n
        tokens[tokens.length - 1].push(current);
        current = "";
        tokens.push([]);
      } else {
        current += ch;
      }
    }
  }
  // Push the last field
  tokens[tokens.length - 1].push(current);
  // Remove empty trailing rows
  const nonEmpty = tokens.filter((row) => row.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length < 2) return [];
  const headers = nonEmpty[0].map((h) => h.trim());
  return nonEmpty.slice(1).map((values) => {
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h] = values[i] ?? ""; });
    return row;
  });
}

function extractAgentToken(opportunityName: string): string {
  // Format: "Client Name - AgentFirstName - ..."
  const parts = opportunityName.split(" - ");
  if (parts.length >= 2) return parts[1].trim();
  return "";
}

function extractClientName(opportunityName: string): string {
  const parts = opportunityName.split(" - ");
  return parts[0].trim();
}

function parseDate(raw: string): string {
  // Accepts ISO (2026-04-03T00:00:00.000Z), MM/DD/YYYY, DD/MM/YYYY, YYYY-MM-DD
  if (!raw) return "";
  try {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d.toISOString().split("T")[0];
  } catch { /* ignore */ }
  return raw;
}

// ── AGENTS FILE PARSER ────────────────────────────────────────────────────────

function parseAgentsCsv(text: string): AgentRow[] {
  const rows = parseCsv(text);
  return rows
    .filter((r) => r["Email"] || r["email"])
    .map((r) => ({
      firstName: (r["First Name"] || r["firstName"] || "").trim(),
      lastName: (r["Last Name"] || r["lastName"] || "").trim(),
      email: (r["Email"] || r["email"] || "").trim().toLowerCase(),
      phone: (r["Phone"] || r["phone"] || "").trim(),
    }))
    .filter((a) => a.email && a.firstName);
}

// ── AgentCombobox ────────────────────────────────────────────────────────────

interface AgentComboboxProps {
  agents: Array<{ id: number; name: string }>;
  value: number | null;
  onChange: (id: number | null) => void;
}

function AgentCombobox({ agents, value, onChange }: AgentComboboxProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selected = value !== null ? agents.find((a) => a.id === value) : null;
  const filtered = search.trim()
    ? agents.filter((a) => (a.name ?? "").toLowerCase().includes(search.toLowerCase()))
    : agents;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Assign agent or skip booking"
          className="h-9 text-xs w-full sm:w-48 min-w-0 justify-between font-normal px-2"
        >
          <span className="truncate">{selected ? selected.name : "— Skip this booking —"}</span>
          <ChevronsUpDown size={12} className="ml-1 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 max-w-[calc(100vw-2rem)] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search agent..."
            value={search}
            onValueChange={setSearch}
            className="h-8 text-xs"
          />
          <CommandList>
            <CommandEmpty>No agent found.</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="unassigned"
                onSelect={() => { onChange(null); setOpen(false); setSearch(""); }}
                className="text-xs"
              >
                <Check size={12} className={`mr-2 ${value === null ? "opacity-100" : "opacity-0"}`} />
                — Skip this booking —
              </CommandItem>
              {filtered.map((a) => (
                <CommandItem
                  key={a.id}
                  value={a.id.toString()}
                  onSelect={() => { onChange(a.id); setOpen(false); setSearch(""); }}
                  className="text-xs"
                >
                  <Check size={12} className={`mr-2 ${value === a.id ? "opacity-100" : "opacity-0"}`} />
                  {a.name}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function AdminImport() {
  const utils = trpc.useUtils();

  // ── Existing agents from DB ───────────────────────────────────────────────────────────────────
  const { data: existingAgents = [], refetch: refetchUsers } = trpc.users.listAgents.useQuery();

  // ── Tab 1: Bulk create agents ───────────────────────────────────────────────────────────────────
  const [agentFile, setAgentFile] = useState<File | null>(null);
  const [parsedAgents, setParsedAgents] = useState<AgentRow[]>([]);
  const [agentCreateResults, setAgentCreateResults] = useState<Array<{ email: string; success: boolean; error?: string }> | null>(null);
  const [creatingAgents, setCreatingAgents] = useState(false);
  const agentFileRef = useRef<HTMLInputElement>(null);

  const bulkCreate = trpc.users.bulkCreate.useMutation({
    onSuccess: (data) => {
      setAgentCreateResults(data.results);
      refetchUsers();
      const succeeded = data.results.filter((r) => r.success).length;
      const skipped = data.results.filter((r) => r.error === "already_exists").length;
      const failed = data.results.filter((r) => !r.success && r.error !== "already_exists").length;
      toast.success(`Done: ${succeeded} created, ${skipped} already existed, ${failed} failed`);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => setCreatingAgents(false),
  });

  const handleAgentFile = useCallback((file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext !== 'csv') {
      toast.error(`Please upload a CSV file (.csv). You uploaded a .${ext} file. If you have a Numbers or Excel file, export it as CSV first (File → Export To → CSV).`);
      return;
    }
    setAgentFile(file);
    setAgentCreateResults(null);
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const agents = parseAgentsCsv(text);
      if (agents.length === 0) {
        toast.error('No valid agent rows found. Make sure the CSV has columns: First Name, Last Name, Email, Phone');
        return;
      }
      setParsedAgents(agents);
    };
    reader.readAsText(file);
  }, []);

  const handleBulkCreate = () => {
    if (!parsedAgents.length) return;
    setCreatingAgents(true);
    bulkCreate.mutate(
      parsedAgents.map((a) => ({
        name: `${a.firstName} ${a.lastName}`.trim(),
        email: a.email,
        phone: a.phone || undefined,
      }))
    );
  };

  // ── Tab 2: Import bookings CSV ───────────────────────────────────────────
  const [bookingFile, setBookingFile] = useState<File | null>(null);
  const [parsedBookings, setParsedBookings] = useState<CsvBookingRow[]>([]);
  const [mappedBookings, setMappedBookings] = useState<MappedBooking[]>([]);
  const [importResults, setImportResults] = useState<{ total: number; succeeded: number; results: Array<{ clientName: string; success: boolean; error?: string }> } | null>(null);
  const [importing, setImporting] = useState(false);
  const [parsingCsv, setParsingCsv] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [showUnmatchedOnly, setShowUnmatchedOnly] = useState(false);
  // Bulk-assign: group unmatched rows by their agentToken
  const unmatchedGroups = (() => {
    const groups: Record<string, number[]> = {};
    mappedBookings.forEach((b, i) => {
      if (b.agentId !== null || !b.agentToken) return;
      const key = b.agentToken.trim();
      if (!groups[key]) groups[key] = [];
      groups[key].push(i);
    });
    return Object.entries(groups).sort((a, b) => b[1].length - a[1].length);
  })();
  const bookingFileRef = useRef<HTMLInputElement>(null);
  const csvWorkerRef = useRef<Worker | null>(null);

  // Cleanup worker on unmount
  useEffect(() => {
    return () => {
      csvWorkerRef.current?.terminate();
    };
  }, []);

  const bulkImport = trpc.bookings.bulkImport.useMutation({
    onSuccess: (data) => {
      setImportResults(data);
      utils.bookings.all.invalidate();
      toast.success(`Import complete: ${data.succeeded}/${data.total} bookings imported`);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => setImporting(false),
  });

  const processRawRows = useCallback(
    (rows: Record<string, string>[]) => {
      const bookings: CsvBookingRow[] = rows
        .filter((r) => r["Opportunity Name"] || r["Name"])
        .map((r) => {
          const oppName = r["Opportunity Name"] || r["Name"] || "";
          const contactName = (r["Contact Name"] || "").trim();
          const agentToken = contactName || extractAgentToken(oppName);
          const clientName = (r["Lead Pax Name"] || extractClientName(oppName)).trim();
          const stageRaw = (r["stage"] || r["Stage"] || "").trim();
          const reimb = (r["Do you require any reimbursements?"] || "").toLowerCase();
          return {
            opportunityName: oppName,
            clientName,
            agentToken,
            closeDate: parseDate(r["Departure Date"] || r["Close Date"] || ""),
            amount: r["Lead Value"] || r["Amount"] || "",
            stage: stageRaw,
            ptsRef: (r["PTS Booking Reference"] || "").trim(),
            topdogRef: (r["Topdog Booking Reference"] || r["2T Number"] || "").trim(),
            twoTNumber: (r["2T Number"] || "").trim(),
            finalSupplierPaymentDate: parseDate(r["Final Supplier Payment Date"] || ""),
            reimbursementsRequired: reimb === "yes" || reimb === "true",
          };
        });
      // Auto-match agents by full name (case-insensitive), with fallback to first+last token matching
      const mapped: MappedBooking[] = bookings.map((b) => {
        const tokenLower = b.agentToken.toLowerCase().trim();
        const tokenParts = tokenLower.split(/\s+/);
        let match = existingAgents.find((a) => (a.name ?? "").toLowerCase() === tokenLower);
        if (!match) {
          match = existingAgents.find((a) => {
            const agentLower = (a.name ?? "").toLowerCase();
            const agentParts = agentLower.split(/\s+/);
            return tokenParts.every((tp) =>
              agentParts.some((ap) => ap === tp || ap.startsWith(tp) || tp.startsWith(ap))
            );
          });
        }
        if (!match && tokenParts.length >= 2) {
          const lastToken = tokenParts[tokenParts.length - 1];
          match = existingAgents.find((a) => {
            const agentParts = (a.name ?? "").toLowerCase().split(/\s+/);
            return agentParts[agentParts.length - 1] === lastToken && agentParts[0].startsWith(tokenParts[0]);
          });
        }
        return { ...b, agentId: match?.id ?? null, agentName: match?.name ?? "" };
      });
      setMappedBookings(mapped);
      setParsingCsv(false);
    },
    [existingAgents]
  );

  const handleBookingFile = useCallback(
    (file: File) => {
      const ext = file.name.split('.').pop()?.toLowerCase();
      if (ext !== 'csv') {
        toast.error(`Please upload a CSV file (.csv). You uploaded a .${ext} file.`);
        return;
      }
      setBookingFile(file);
      setImportResults(null);
      setMappedBookings([]);
      setParsingCsv(true);
      // Terminate any existing worker
      csvWorkerRef.current?.terminate();
      const worker = new CsvParserWorker();
      csvWorkerRef.current = worker;
      worker.onmessage = (e: MessageEvent) => {
        worker.terminate();
        csvWorkerRef.current = null;
        if (e.data.type === "done") {
          processRawRows(e.data.rows);
        } else {
          setParsingCsv(false);
          toast.error(`CSV parse error: ${e.data.message}`);
        }
      };
      worker.onerror = (err) => {
        worker.terminate();
        csvWorkerRef.current = null;
        setParsingCsv(false);
        toast.error(`Failed to parse CSV: ${err.message}`);
      };
      const reader = new FileReader();
      reader.onload = (e) => {
        // Transfer the ArrayBuffer to the worker (zero-copy) instead of
        // postMessage-ing a string copy, to halve peak memory usage
        const buffer = e.target?.result as ArrayBuffer;
        worker.postMessage({ type: "parse", buffer }, [buffer]);
      };
      reader.readAsArrayBuffer(file);
    },
    [processRawRows]
  );

  const updateMapping = (index: number, agentId: number | null) => {
    setMappedBookings((prev) =>
      prev.map((b, i) => {
        if (i !== index) return b;
        const agent = existingAgents.find((a) => a.id === agentId);
        return { ...b, agentId, agentName: agent?.name ?? "" };
      })
    );
  };

  const handleImport = () => {
    const toImport = mappedBookings.filter((b) => b.agentId !== null);
    if (!toImport.length) {
      toast.error("No bookings have an agent assigned. Please map agents before importing.");
      return;
    }
    setImporting(true);
    bulkImport.mutate(
      toImport.map((b) => {
        const rawDate = b.closeDate;
        let departureDate: Date;
        try {
          // Try MM/DD/YYYY or YYYY-MM-DD
          const parts = rawDate.includes("/") ? rawDate.split("/") : rawDate.split("-");
          if (rawDate.includes("/") && parts.length === 3) {
            departureDate = new Date(`${parts[2]}-${parts[0].padStart(2, "0")}-${parts[1].padStart(2, "0")}`);
          } else {
            departureDate = new Date(rawDate);
          }
          if (isNaN(departureDate.getTime())) departureDate = new Date();
        } catch {
          departureDate = new Date();
        }
        const commission = b.amount ? parseFloat(b.amount.replace(/[^0-9.]/g, "")) : undefined;
        let finalPaymentDate: Date | undefined;
        if (b.finalSupplierPaymentDate) {
          const d = new Date(b.finalSupplierPaymentDate);
          if (!isNaN(d.getTime())) finalPaymentDate = d;
        }
        return {
          agentId: b.agentId!,
          clientName: b.clientName || b.opportunityName,
          departureDate,
          currentStage: mapStage(b.stage),
          reimbursementsRequired: b.reimbursementsRequired,
          expectedCommission: commission && !isNaN(commission) ? commission : undefined,
          ptsRef: b.ptsRef || undefined,
          topdogRef: b.topdogRef || undefined,
          finalSupplierPaymentDate: finalPaymentDate,
        };
      })
    );
  };

  const filteredMappings = mappedBookings.filter((b) => {
    if (showUnmatchedOnly && b.agentId !== null) return false;
    if (!searchFilter) return true;
    const q = searchFilter.toLowerCase();
    return (
      b.clientName.toLowerCase().includes(q) ||
      b.agentToken.toLowerCase().includes(q) ||
      b.agentName.toLowerCase().includes(q)
    );
  });

  const bulkAssign = (indices: number[], agentId: number | null) => {
    const agent = agentId !== null ? existingAgents.find((a) => a.id === agentId) : null;
    setMappedBookings((prev) =>
      prev.map((b, i) =>
        indices.includes(i) ? { ...b, agentId, agentName: agent?.name ?? "" } : b
      )
    );
  };

  const unmappedCount = mappedBookings.filter((b) => b.agentId === null).length;
  const mappedCount = mappedBookings.filter((b) => b.agentId !== null).length;

  // ── Tab 3: Send credentials ──────────────────────────────────────────────
  const [credSearch, setCredSearch] = useState("");
  const [sendingAll, setSendingAll] = useState(false);
  const [sendingId, setSendingId] = useState<number | null>(null);

  const sendCredentials = trpc.users.sendCredentials.useMutation({
    onSuccess: (_, vars) => {
      toast.success("Credentials sent");
      setSendingId(null);
      refetchUsers();
    },
    onError: (e) => { toast.error(e.message); setSendingId(null); },
  });

  const bulkSendCredentials = trpc.users.bulkSendCredentials.useMutation({
    onSuccess: (data) => {
      const ok = data.results.filter((r) => r.success).length;
      toast.success(`Credentials sent to ${ok} agents`);
      setSendingAll(false);
      refetchUsers();
    },
    onError: (e) => { toast.error(e.message); setSendingAll(false); },
  });

  const agentsNeverSentCreds = existingAgents.filter((a) => !(a as any).credentialsSentAt);
  const filteredAgents = existingAgents.filter((a) => {
    if (!credSearch) return true;
    return (a.name ?? "").toLowerCase().includes(credSearch.toLowerCase()) ||
      (a.email ?? "").toLowerCase().includes(credSearch.toLowerCase());
  });

  return (
    <div className="portal-page portal-v2-page space-y-6">
      <div className="portal-page-header">
        <div className="min-w-0">
        <h1 className="text-2xl font-bold text-foreground">Import &amp; Setup</h1>
        <p className="text-muted-foreground mt-1">
          Create agent accounts, import bookings from CSV, and send login credentials when ready.
        </p>
        </div>
      </div>

      <Tabs defaultValue="agents" className="grid grid-cols-1 xl:grid-cols-[16rem_minmax(0,1fr)] gap-5 items-start">
        <aside aria-label="Setup stages and account readiness" className="space-y-5">
          <div className="portal-panel p-4 space-y-3"><h2 className="text-sm font-semibold">Setup stages</h2>
        <TabsList className="portal-action-row grid grid-cols-1 h-auto w-full">
          <TabsTrigger value="agents">
            <UserPlus size={14} className="mr-1.5" />
            Create Agents
          </TabsTrigger>
          <TabsTrigger value="bookings">
            <FileText size={14} className="mr-1.5" />
            Import Bookings
          </TabsTrigger>
          <TabsTrigger value="credentials">
            <Send size={14} className="mr-1.5" />
            Send Credentials
          </TabsTrigger>
        </TabsList>

          </div>
      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-1 gap-3">
        <Card className="portal-panel">
          <CardContent className="pt-4 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center">
                <Users size={18} className="text-blue-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{existingAgents.length}</p>
                <p className="text-sm text-muted-foreground">Agent Accounts</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel">
          <CardContent className="pt-4 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-amber-100 flex items-center justify-center">
                <Mail size={18} className="text-amber-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{agentsNeverSentCreds.length}</p>
                <p className="text-sm text-muted-foreground">Awaiting Credentials</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="portal-panel">
          <CardContent className="pt-4 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-lg bg-green-100 flex items-center justify-center">
                <CheckCircle2 size={18} className="text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{existingAgents.length - agentsNeverSentCreds.length}</p>
                <p className="text-sm text-muted-foreground">Credentials Sent</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

        </aside>
        <section aria-label="Import setup workspace" className="min-w-0">
        {/* ── Tab 1: Create Agents ─────────────────────────────────────────── */}
        <TabsContent value="agents" className="space-y-4 mt-4">
          <Card className="portal-panel">
            <CardHeader>
              <CardTitle className="text-base">Bulk Create Agent Accounts</CardTitle>
              <CardDescription>
                Upload a CSV with columns: <code className="text-xs bg-muted px-1 rounded">First Name, Last Name, Email, Phone</code>.
                Accounts are created silently — no login emails are sent. Use the "Send Credentials" tab when ready.
              </CardDescription>
            </CardHeader>
            <CardContent className={`grid grid-cols-1 ${parsedAgents.length > 0 || agentCreateResults ? "lg:grid-cols-[minmax(14rem,0.65fr)_minmax(0,1fr)]" : ""} gap-5 items-start`}>
              <section aria-label="Agent CSV upload" className="space-y-3 min-w-0">
              <h3 className="text-sm font-semibold">1. Prepare the accounts file</h3>
              <div
                className="border-2 border-dashed border-border rounded-lg p-4 sm:p-8 text-center break-words cursor-pointer hover:border-primary/50 transition-colors"
                onClick={() => agentFileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files[0];
                  if (file) handleAgentFile(file);
                }}
              >
                <Upload size={24} className="mx-auto mb-2 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  {agentFile ? agentFile.name : "Drop a CSV file here or click to browse"}
                </p>
                {!agentFile && (
                  <p className="text-xs text-muted-foreground mt-1">
                    CSV format only. If you have a Numbers or Excel file, export it as CSV first:
                    <strong> File → Export To → CSV</strong>
                  </p>
                )}
                <input
                  ref={agentFileRef}
                  type="file"
                  accept=".csv,.CSV"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleAgentFile(f); }}
                />
              </div>

              </section>
              {(parsedAgents.length > 0 || agentCreateResults) && (
              <section aria-label="Agent CSV review and results" className="space-y-4 min-w-0">
                <h3 className="text-sm font-semibold">2. Review and create accounts</h3>
              {parsedAgents.length > 0 && !agentCreateResults && (
                <div className="space-y-3">
                  <div className="portal-action-row flex-col sm:flex-row items-stretch sm:items-center justify-between">
                    <p className="text-sm font-medium">{parsedAgents.length} agents parsed</p>
                    <Button onClick={handleBulkCreate} disabled={creatingAgents}>
                      {creatingAgents ? "Creating..." : `Create ${parsedAgents.length} Accounts`}
                    </Button>
                  </div>
                  <div className="portal-table-scroll max-h-64 overflow-y-auto border rounded-lg">
                    <table className="w-full min-w-[540px] text-sm">
                      <thead className="bg-muted/50 sticky top-0">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">Name</th>
                          <th className="text-left px-3 py-2 font-medium">Email</th>
                          <th className="text-left px-3 py-2 font-medium">Phone</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parsedAgents.map((a, i) => (
                          <tr key={i} className="border-t">
                            <td className="px-3 py-2">{a.firstName} {a.lastName}</td>
                            <td className="px-3 py-2 text-muted-foreground">{a.email}</td>
                            <td className="px-3 py-2 text-muted-foreground">{a.phone || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {agentCreateResults && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="bg-green-50 rounded-lg p-3 text-center">
                      <p className="text-xl font-bold text-green-700">{agentCreateResults.filter((r) => r.success).length}</p>
                      <p className="text-xs text-green-600">Created</p>
                    </div>
                    <div className="bg-amber-50 rounded-lg p-3 text-center">
                      <p className="text-xl font-bold text-amber-700">{agentCreateResults.filter((r) => r.error === "already_exists").length}</p>
                      <p className="text-xs text-amber-600">Already Existed</p>
                    </div>
                    <div className="bg-red-50 rounded-lg p-3 text-center">
                      <p className="text-xl font-bold text-red-700">{agentCreateResults.filter((r) => !r.success && r.error !== "already_exists").length}</p>
                      <p className="text-xs text-red-600">Failed</p>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    Accounts created successfully. Go to the "Send Credentials" tab when you're ready to activate agents.
                  </p>
                </div>
              )}
              </section>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Tab 2: Import Bookings ───────────────────────────────────────── */}
        <TabsContent value="bookings" className="space-y-4 mt-4">
          <Card className="portal-panel">
            <CardHeader>
              <CardTitle className="text-base">Import Bookings from CSV</CardTitle>
              <CardDescription>
                Upload your GHL pipeline CSV export. Agent names are matched from the <strong>Contact Name</strong> column,
                client names from <strong>Lead Pax Name</strong>. Stage, PTS ref, Topdog ref, departure date, and payment date
                are all mapped automatically. Review and correct agent assignments before importing.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <section aria-label="Booking import preparation" className="portal-v2-form-section space-y-4">
                <h3 className="text-sm font-semibold">1. Upload the booking export</h3>
              {existingAgents.length === 0 && (
                <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                  <span>No agent accounts exist yet. Create agent accounts first in the "Create Agents" tab so bookings can be matched correctly.</span>
                </div>
              )}

              <div
                className={`border-2 border-dashed rounded-lg p-4 sm:p-8 text-center break-words transition-colors ${
                  parsingCsv ? "border-primary/40 bg-muted/30 cursor-wait" : "border-border cursor-pointer hover:border-primary/50"
                }`}
                onClick={() => !parsingCsv && bookingFileRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (parsingCsv) return;
                  const file = e.dataTransfer.files[0];
                  if (file) handleBookingFile(file);
                }}
              >
                {parsingCsv ? (
                  <>
                    <div className="animate-spin rounded-full h-6 w-6 border-b-2 mx-auto mb-2" style={{ borderColor: "var(--primary)" }} />
                    <p className="text-sm text-muted-foreground">Parsing CSV in background… this may take a few seconds for large files.</p>
                    {bookingFile && <p className="text-xs text-muted-foreground mt-1">{bookingFile.name}</p>}
                  </>
                ) : (
                  <>
                    <Upload size={24} className="mx-auto mb-2 text-muted-foreground" />
                    <p className="text-sm text-muted-foreground">
                      {bookingFile && mappedBookings.length > 0 ? bookingFile.name : "Drop your GHL CSV here or click to browse"}
                    </p>
                  </>
                )}
                <input
                  ref={bookingFileRef}
                  type="file"
                  accept=".csv"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleBookingFile(f); }}
                />
              </div>

              </section>
              {(mappedBookings.length > 0 || importResults) && (
              <section aria-label="Booking assignments and import results" className="space-y-4">
                <h3 className="text-sm font-semibold">2. Review assignments before import</h3>
              {mappedBookings.length > 0 && !importResults && (
                <div className="space-y-3">
                  {/* Summary */}
                  <div className="portal-filters flex-col sm:flex-row items-stretch sm:items-center justify-between">
                    <div className="portal-action-row">
                      <Badge variant="secondary" className="bg-green-100 text-green-800">
                        <CheckCircle2 size={12} className="mr-1" />
                        {mappedCount} matched
                      </Badge>
                      {unmappedCount > 0 && (
                        <Badge variant="secondary" className="bg-amber-100 text-amber-800">
                          <AlertTriangle size={12} className="mr-1" />
                          {unmappedCount} unmatched
                        </Badge>
                      )}
                    </div>
                    <div className="portal-action-row flex-col sm:flex-row items-stretch sm:items-center">
                      <div className="relative pt-6">
                        <label htmlFor="import-booking-search" className="absolute top-0 left-0 text-xs font-medium">Search bookings</label>
                        <Search size={14} className="absolute left-2.5 bottom-2.5 text-muted-foreground" />
                        <Input
                          id="import-booking-search"
                          placeholder="Search bookings..."
                          value={searchFilter}
                          onChange={(e) => setSearchFilter(e.target.value)}
                          className="pl-8 h-9 w-full sm:w-48 text-sm"
                        />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        className={`h-8 text-xs gap-1.5 ${showUnmatchedOnly ? "bg-amber-100 border-amber-400 text-amber-800" : ""}`}
                        onClick={() => setShowUnmatchedOnly((v) => !v)}
                      >
                        <AlertTriangle size={12} />
                        {showUnmatchedOnly ? "Show all" : `Unmatched only (${unmappedCount})`}
                      </Button>
                      <Button onClick={handleImport} disabled={importing || mappedCount === 0}>
                        {importing ? "Importing..." : `Import ${mappedCount} Bookings`}
                      </Button>
                    </div>
                  </div>

                  {unmappedCount > 0 && (
                    <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
                      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                      <span>
                        {unmappedCount} bookings could not be automatically matched to an agent. Please assign them manually below, or they will be skipped during import.
                      </span>
                    </div>
                  )}

                  {/* Bulk-assign panel: one row per unique unmatched agent token */}
                  {unmatchedGroups.length > 0 && (
                    <div className="border rounded-lg overflow-hidden">
                      <div className="bg-amber-50 border-b px-3 py-2 flex items-center gap-2">
                        <AlertTriangle size={14} className="text-amber-600 shrink-0" />
                        <span className="text-xs font-semibold text-amber-800">Bulk Assign Unmatched Agents ({unmatchedGroups.length} unique names)</span>
                      </div>
                      <div className="divide-y">
                        {unmatchedGroups.map(([token, indices]) => (
                          <div key={token} className="flex flex-col sm:flex-row sm:items-center gap-3 px-3 py-2">
                            <div className="flex-1 min-w-0">
                              <span className="text-sm font-medium break-words block">{token}</span>
                              <span className="text-xs text-muted-foreground">{indices.length} booking{indices.length !== 1 ? "s" : ""}</span>
                            </div>
                            <AgentCombobox
                              agents={existingAgents}
                              value={null}
                              onChange={(id) => {
                                if (id !== null) bulkAssign(indices, id);
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="portal-table-scroll max-h-96 overflow-y-auto border rounded-lg">
                    <table className="w-full min-w-[800px] text-sm">
                      <thead className="bg-muted/50 sticky top-0">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">Client Name</th>
                              <th className="text-left px-3 py-2 font-medium">Agent (Contact Name)</th>
                          <th className="text-left px-3 py-2 font-medium">Assigned Agent</th>
                          <th className="text-left px-3 py-2 font-medium">Stage</th>
                          <th className="text-left px-3 py-2 font-medium">Close Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredMappings.map((b, i) => {
                          const realIndex = mappedBookings.indexOf(b);
                          return (
                            <tr key={i} className={`border-t ${b.agentId === null ? "bg-amber-50/50" : ""}`}>
                              <td className="px-3 py-2 font-medium max-w-[180px] truncate">{b.clientName}</td>
                              <td className="px-3 py-2 text-muted-foreground">{b.agentToken || "—"}</td>
                              <td className="px-3 py-2">
                                <AgentCombobox
                                  agents={existingAgents}
                                  value={b.agentId}
                                  onChange={(id) => updateMapping(realIndex, id)}
                                />
                              </td>
                              <td className="px-3 py-2">
                                <Badge variant="outline" className="text-xs">{mapStage(b.stage)}</Badge>
                              </td>
                              <td className="px-3 py-2 text-muted-foreground">{b.closeDate || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {importResults && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="bg-green-50 rounded-lg p-4 text-center">
                      <p className="text-3xl font-bold text-green-700">{importResults.succeeded}</p>
                      <p className="text-sm text-green-600">Bookings Imported</p>
                    </div>
                    <div className="bg-red-50 rounded-lg p-4 text-center">
                      <p className="text-3xl font-bold text-red-700">{importResults.total - importResults.succeeded}</p>
                      <p className="text-sm text-red-600">Failed</p>
                    </div>
                  </div>
                  {importResults.results.filter((r) => !r.success).length > 0 && (
                    <div className="border rounded-lg overflow-hidden">
                      <div className="bg-red-50 px-3 py-2 text-sm font-medium text-red-800">Failed imports</div>
                      {importResults.results.filter((r) => !r.success).map((r, i) => (
                        <div key={i} className="px-3 py-2 text-sm border-t flex items-center gap-2">
                          <XCircle size={14} className="text-red-500 shrink-0" />
                          <span className="font-medium">{r.clientName}</span>
                          <span className="text-muted-foreground">— {r.error}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              </section>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Tab 3: Send Credentials ──────────────────────────────────────── */}
        <TabsContent value="credentials" className="space-y-4 mt-4">
          <Card className="portal-panel">
            <CardHeader>
              <CardTitle className="text-base">Send Login Credentials</CardTitle>
              <CardDescription>
                When you're ready to activate agents, send their login credentials. Each agent will receive an email
                with their temporary password and a prompt to set a new one on first login.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_18rem] gap-5 items-start">
              <section aria-label="Agent credentials directory" className="min-w-0 space-y-4">
              <div className="portal-filters relative pt-6">
                <label htmlFor="import-agent-search" className="absolute top-0 left-0 text-sm font-medium">Search agents</label>
                <Search size={14} className="absolute left-3 bottom-3 text-muted-foreground" />
                <Input
                  id="import-agent-search"
                  placeholder="Search agents..."
                  value={credSearch}
                  onChange={(e) => setCredSearch(e.target.value)}
                  className="pl-9"
                />
              </div>

              <div className="portal-table-scroll border rounded-lg">
                <table className="w-full min-w-[700px] text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Agent</th>
                      <th className="text-left px-3 py-2 font-medium">Email</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-right px-3 py-2 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAgents.length === 0 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">No agents found</td>
                      </tr>
                    )}
                    {filteredAgents.map((a) => {
                      const sent = !!(a as any).credentialsSentAt;
                      return (
                        <tr key={a.id} className="border-t">
                          <td className="px-3 py-2 font-medium">{a.name}</td>
                          <td className="px-3 py-2 text-muted-foreground">{a.email}</td>
                          <td className="px-3 py-2">
                            {sent ? (
                              <Badge variant="secondary" className="bg-green-100 text-green-800 text-xs">
                                <CheckCircle2 size={11} className="mr-1" />
                                Sent {new Date((a as any).credentialsSentAt).toLocaleDateString("en-GB")}
                              </Badge>
                            ) : (
                              <Badge variant="secondary" className="bg-amber-100 text-amber-800 text-xs">
                                Not sent
                              </Badge>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={sendingId === a.id}
                              onClick={() => {
                                setSendingId(a.id);
                                sendCredentials.mutate({ userId: a.id });
                              }}
                            >
                              {sendingId === a.id ? "Sending..." : sent ? "Resend" : "Send"}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </section>
              <aside aria-label="Credentials activation action" className="space-y-4">
                <h3 className="text-sm font-semibold">Activate when ready</h3>
                <p className="text-sm text-muted-foreground">Review each agent's delivery status in the directory. Send or resend to an individual, or use the existing bulk action for agents who have never received credentials.</p>
              {agentsNeverSentCreds.length > 0 && (
                <div className="portal-action-row flex-col sm:flex-row items-stretch sm:items-center justify-between p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex items-center gap-2 text-sm text-amber-800">
                    <AlertTriangle size={16} />
                    <span><strong>{agentsNeverSentCreds.length}</strong> agents have never received login credentials</span>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      setSendingAll(true);
                      bulkSendCredentials.mutate({ userIds: agentsNeverSentCreds.map((a) => a.id) });
                    }}
                    disabled={sendingAll}
                  >
                    {sendingAll ? "Sending..." : `Send to All ${agentsNeverSentCreds.length}`}
                  </Button>
                </div>
              )}

              </aside>
            </CardContent>
          </Card>
        </TabsContent>
        </section>
      </Tabs>
    </div>
  );
}
