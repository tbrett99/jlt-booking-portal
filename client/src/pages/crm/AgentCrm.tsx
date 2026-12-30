import { useState, useRef, useEffect, useId } from "react";
import { useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { resolveDocUrl } from "@/lib/docUrl";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { format } from "date-fns";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Search, UserCheck, Banknote, Eye, EyeOff, Plus, Trash2,
  Upload, BadgeCheck, MapPin, Phone, Mail, Building2,
  Calendar, CreditCard, User, FileText, CheckSquare, Square,
  ChevronDown, X, Pencil, Clock, ArrowRight, CheckCircle2,
  Shield, ShieldOff, ExternalLink, FileSignature, ScrollText, Printer, RefreshCw, Zap,
  GraduationCap, LayoutDashboard, HandHeart, WalletCards, Wrench, Archive, ClipboardCheck
} from "lucide-react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { useOwnedCallQuery } from "@/components/staff-calls/useOwnedCallQuery";
import { canManageTrailblazer, hasTrailblazerTag, loadedCrmTags, TRAILBLAZER_TAG, TrailblazerBadge } from "./TrailblazerPresentation";
import { DEPARTURE_REASON_OPTIONS, type DepartureReasonKey } from "@shared/departure-reasons";
import { canLinkGoCardlessMandate } from "@shared/gocardless-mandate-status";
import { getOffboardingChecklist } from "@shared/offboarding-checklist";
import { AgentMergeDialog } from "@/components/AgentMergeDialog";
import { AgentMergeHistory } from "@/components/AgentMergeHistory";
import { CrmSupplierAccess } from "@/components/CrmSupplierAccess";
import StaffCallCrmHistory from "@/components/StaffCallCrmHistory";
import { PaymentFollowupPanel } from "@/components/payment-followups/PaymentFollowups";
import AgentSecurityTab from "@/components/mfa-support/AgentSecurityTab";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  CRM_MEMBERSHIP_OPTIONS, CRM_STATUS_OPTIONS, currentCrmMembership, currentCrmStatus,
  matchesCrmListFilters, type CrmMembershipFilter, type CrmStatusFilter,
} from "@shared/crm-list-filters";

import { AgreementEvidenceList, AgreementEvidenceLinks, useAgreementActor, useAgreementEvidence } from "@/components/signed-agreements/AgreementUi";

const UK_REGIONS = [
  "North West", "North East", "Yorkshire and the Humber", "East Midlands",
  "West Midlands", "East of England", "London", "South East", "South West",
  "Wales", "Scotland", "Northern Ireland",
];

const AGENT_STATUS_OPTIONS = [
  { value: "active", label: "Active", color: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400" },
  { value: "paused", label: "Paused", color: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400" },
  { value: "in_notice", label: "In Notice", color: "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400" },
  { value: "suspended", label: "Suspended", color: "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400" },
  { value: "cancelled", label: "Cancelled", color: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400" },
];

const MEMBERSHIP_TIERS = [
  "Business Class",
  "Business Duo",
  "Business Trio",
  "First Class",
  "First Class Duo",
  "Economy",
  "CORE",
];

type CrmProfile = {
  uniqueAgentId: string | null;
  jltEmail: string | null;
  personalEmail: string | null;
  businessEmail: string | null;
  correspondenceEmailKind?: "jlt" | "personal" | "business" | null;
  mobile: string | null;
  ukRegion: string | null;
  bankAccountName: string | null;
  membershipTier: string | null;
  agentStatus: string | null;
  businessName: string | null;
  retailerCode: string | null;
  introducedBy: string | null;
  dateJoined: string | null;
  monthlySub: string | null;
  internalNotes: string | null;
  trainingStage: string | null;
  topdogRetailerName: string | null;
  topdogRetailerCode: string | null;
  teamId?: number | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  postcode?: string | null;
  adminNotes?: string | null;
  idDocUrl?: string | null;
  idDocKey?: string | null;
  proofOfAddressUrl?: string | null;
  proofOfAddressKey?: string | null;
  bankSortCode?: string | null;
  bankAccountNumber?: string | null;
  orbitEnabled?: boolean | null;
  inContract?: boolean | null;
  emergencyContactName?: string | null;
  emergencyContactPhone?: string | null;
};

type AgentRow = {
  id: number;
  name: string | null;
  email: string | null;
  phone: string | null;
  isActive?: boolean;
  portalStatus: "onboarding" | "active" | "paused" | "suspended" | "in_notice" | "cancelled";
  createdAt: Date;
  tags: string[];
  crmProfile: CrmProfile | null;
  teamId?: number | null;
};

export const CRM_AGENT_RECORD_SECTIONS = [
  { id: "overview", label: "Overview", description: "Contact, membership and attention", icon: LayoutDashboard },
  { id: "relationship", label: "Relationship", description: "Notes, engagement, team and emails", icon: HandHeart },
  { id: "membership-payments", label: "Membership & payments", description: "Direct Debit, bank details and F&F", icon: WalletCards },
  { id: "academy", label: "Academy", description: "Training access and learning activity", icon: GraduationCap },
  { id: "operations", label: "Operations", description: "Onboarding and supplier access", icon: Wrench },
  { id: "record-history", label: "Record & history", description: "Profile, documents and history", icon: Archive },
  { id: "security", label: "Security", description: "Login email, password reset, authenticator and agent view", icon: Shield },
] as const;

export type CrmAgentRecordSection = typeof CRM_AGENT_RECORD_SECTIONS[number]["id"];

const LEGACY_CRM_TAB_SECTION: Record<string, CrmAgentRecordSection> = {
  profile: "record-history",
  activity: "record-history",
  docs: "record-history",
  history: "record-history",
  emails: "relationship",
  notes: "relationship",
  engagement: "relationship",
  team: "relationship",
  tags: "relationship",
  dd: "membership-payments",
  "direct-debit": "membership-payments",
  bank: "membership-payments",
  fnf: "membership-payments",
  academy: "academy",
  onboarding: "operations",
  suppliers: "operations",
};

export function resolveCrmAgentRecordSection(value?: string | null): CrmAgentRecordSection {
  if (value && CRM_AGENT_RECORD_SECTIONS.some((section) => section.id === value)) {
    return value as CrmAgentRecordSection;
  }
  return LEGACY_CRM_TAB_SECTION[value ?? ""] ?? "overview";
}

// Render note content with attachment links as clickable anchors
function NoteContent({ content }: { content: string }) {
  const parts = content.split(/(\[Attachment:[^\]]+\]\([^)]+\))/g);
  return (
    <p className="text-sm whitespace-pre-wrap leading-relaxed">
      {parts.map((part, i) => {
        const m = part.match(/^\[Attachment:\s*([^\]]+)\]\(([^)]+)\)$/);
        if (m) {
          const [, fileName, url] = m;
          return (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
              style={{ color: "#25736F" }}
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

function StatusBadge({ status }: { status: string | null | undefined }) {
  const opt = AGENT_STATUS_OPTIONS.find(o => o.value === (status ?? "active"));
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${opt?.color ?? "bg-muted text-muted-foreground"}`}>{opt?.label ?? "Other / unknown"}</span>;
}

function SyncGcButton({ onSynced }: { onSynced: () => void }) {
  const utils = trpc.useUtils();
  const syncMutation = trpc.gocardless.syncSubscriptions.useMutation({
    onSuccess: (result) => {
      toast.success(
        `GoCardless sync complete — ${result.activeSubscriptions} active subscriptions` +
        (result.subscriptionsCreated > 0 ? `, ${result.subscriptionsCreated} new` : '') +
        (result.subscriptionsUpdated > 0 ? `, ${result.subscriptionsUpdated} updated` : '') +
        (result.mandatesUpdated > 0 ? `, ${result.mandatesUpdated} mandates refreshed` : '')
      );
      onSynced();
      void utils.membershipPayments.invalidate();
    },
    onError: (e) => toast.error(`Sync failed: ${e.message}`),
  });
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => syncMutation.mutate()}
      disabled={syncMutation.isPending}
      className="gap-2"
    >
      <Zap className="h-3.5 w-3.5" />
      {syncMutation.isPending ? 'Syncing...' : 'Sync GoCardless'}
    </Button>
  );
}

function CrmMultiSelect<T extends string>({ label, options, selected, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  selected: readonly T[];
  onChange: (values: T[]) => void;
}) {
  const id = useId();
  const summary = selected.length ? options.filter(option => selected.includes(option.value)).map(option => option.label).join(" OR ") : "All";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="min-w-40 justify-between gap-3" aria-label={`${label}: ${summary}`} title={summary}>
          <span>{label} <span className="text-muted-foreground">{selected.length ? `(${selected.length})` : "· All"}</span></span>
          <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3" aria-label={`${label} filters`}>
        <fieldset aria-describedby={`${id}-help`}>
          <legend className="text-sm font-semibold">{label}</legend>
          <p id={`${id}-help`} className="mb-2 mt-1 text-xs text-muted-foreground">Match any selected option. None selected means all.</p>
          <div className="max-h-72 space-y-0.5 overflow-y-auto">
            {options.map(option => (
              <label key={option.value} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:w-full max-sm:max-w-full"
                  checked={selected.includes(option.value)}
                  onChange={(event) => onChange(event.target.checked ? [...selected, option.value] : selected.filter(value => value !== option.value))}
                />
                {option.label}
              </label>
            ))}
          </div>
          <Button type="button" size="sm" variant="ghost" className="mt-2 w-full" disabled={!selected.length} onClick={() => onChange([])}>Clear {label.toLowerCase()}</Button>
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}

const CRM_PAGE_SIZE = 50;

export default function AgentCrm() {
  const routeSearch = useSearch();
  const [location, setLocation] = useLocation();
  const routeParams = new URLSearchParams(routeSearch);
  const requestedAgentId = Number(routeParams.get("agent"));
  const requestedSection = resolveCrmAgentRecordSection(routeParams.get("tab"));
  const [search, setSearch] = useState("");
  const [statusFilters, setStatusFilters] = useState<CrmStatusFilter[]>([]);
  const [membershipFilters, setMembershipFilters] = useState<CrmMembershipFilter[]>([]);
  const [trailblazersOnly, setTrailblazersOnly] = useState(false);
  const { user: recognitionUser, loading: recognitionLoading, error: recognitionError } = useAuth();
  const canFilterTrailblazers = !recognitionLoading && !recognitionError && canManageTrailblazer(recognitionUser);
  const canViewSecurityProgress = !recognitionLoading && !recognitionError && recognitionUser &&
    recognitionUser.isActive === true && recognitionUser.portalStatus === "active" &&
    recognitionUser.mustChangePassword === false && recognitionUser.readOnly !== true &&
    ["admin", "super_admin"].includes(recognitionUser.role) &&
    recognitionUser.email?.trim().toLowerCase() !== "1t0pbsh3@mail.grokbot.com" &&
    !("supportImpersonation" in recognitionUser && recognitionUser.supportImpersonation);
  const [page, setPage] = useState(1);
  const [selectedAgent, setSelectedAgent] = useState<AgentRow | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const closedRequestedAgentId = useRef<number | null>(null);

  const { data: agents = [], refetch, isLoading: agentsLoading, isError: agentsError, isFetching: agentsFetching } = trpc.crm.agentCrm.list.useQuery();
  const { data: teams = [], isLoading: teamsLoading, isError: teamsError, refetch: refetchTeams } = trpc.crm.agentCrm.listTeams.useQuery();
  const { data: currentPaymentIssues = [] } = trpc.gocardless.adminGetCurrentPaymentIssues.useQuery();
  const failedPaymentUserIds = new Set(currentPaymentIssues.map((e) => e.userId));

  useEffect(() => {
    if (!Number.isSafeInteger(requestedAgentId) || requestedAgentId <= 0) {
      closedRequestedAgentId.current = null;
      return;
    }
    if (closedRequestedAgentId.current === requestedAgentId) return;
    const requested = (agents as AgentRow[]).find((a) => a.id === requestedAgentId);
    if (requested) { setSelectedAgent(requested); setSheetOpen(true); }
  }, [requestedAgentId, agents]);

  const closeProfile = () => {
    // A list refresh must not reopen a dismissed deep link while navigation settles.
    closedRequestedAgentId.current = requestedAgentId;
    setSheetOpen(false);
    if (routeParams.has("agent")) {
      // useSearch decodes URI escapes; raw search keeps unrelated values intact.
      const remainingParams = new URLSearchParams(window.location.search);
      remainingParams.delete("agent");
      const remainingSearch = remainingParams.toString();
      setLocation(`${location}${remainingSearch ? `?${remainingSearch}` : ""}${window.location.hash}`, { replace: true });
    }
  };

  const filtered = (agents as AgentRow[]).filter(agent => matchesCrmListFilters(agent, { search, memberships: membershipFilters, statuses: statusFilters }, teams)
    && (!canFilterTrailblazers || !trailblazersOnly || hasTrailblazerTag(agent.tags)));
  const pageCount = Math.max(1, Math.ceil(filtered.length / CRM_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * CRM_PAGE_SIZE;
  const pagedAgents = filtered.slice(pageStart, pageStart + CRM_PAGE_SIZE);
  const hasFilters = !!search || !!membershipFilters.length || !!statusFilters.length || (canFilterTrailblazers && trailblazersOnly);
  const membershipSummary = CRM_MEMBERSHIP_OPTIONS.filter(option => membershipFilters.includes(option.value)).map(option => option.label).join(" OR ");
  const statusSummary = CRM_STATUS_OPTIONS.filter(option => statusFilters.includes(option.value)).map(option => option.label).join(" OR ");
  const clearFilters = () => { setSearch(""); setMembershipFilters([]); setStatusFilters([]); setTrailblazersOnly(false); setPage(1); };

  useEffect(() => { setPage(current => Math.min(current, pageCount)); }, [pageCount]);

  const exportCsv = () => {
    const headers = [
      "Name", "Agent ID", "JLT Email", "Personal Email", "Business Email",
      "Phone", "Business Name", "Membership Tier", "Status", "UK Region",
      "Retailer Code", "Topdog Retailer Name", "Topdog Retailer Code",
      "Monthly Sub", "Date Joined", "Introduced By", "Training Stage",
      "Address Line 1", "Address Line 2", "City", "Postcode",
      "Bank Account Name", "Portal Status", "Tags",
    ];
    const rows = filtered.map((a) => [
      a.name ?? "",
      a.crmProfile?.uniqueAgentId ?? "",
      a.crmProfile?.jltEmail ?? "",
      a.crmProfile?.personalEmail ?? "",
      a.crmProfile?.businessEmail ?? "",
      a.phone ?? "",
      a.crmProfile?.businessName ?? "",
      currentCrmMembership(a, teams).label,
      currentCrmStatus(a),
      a.crmProfile?.ukRegion ?? "",
      a.crmProfile?.retailerCode ?? "",
      a.crmProfile?.topdogRetailerName ?? "",
      a.crmProfile?.topdogRetailerCode ?? "",
      a.crmProfile?.monthlySub ?? "",
      a.crmProfile?.dateJoined ? format(new Date(a.crmProfile.dateJoined), "dd/MM/yyyy") : "",
      a.crmProfile?.introducedBy ?? "",
      a.crmProfile?.trainingStage ?? "",
      a.crmProfile?.addressLine1 ?? "",
      a.crmProfile?.addressLine2 ?? "",
      a.crmProfile?.city ?? "",
      a.crmProfile?.postcode ?? "",
      a.crmProfile?.bankAccountName ?? "",
      a.portalStatus,
      (a.tags ?? []).join("; "),
    ]);
    const csv = [headers, ...rows]
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const suffix = [...membershipFilters, ...statusFilters].map(value => `-${value.replaceAll("_", "-")}`).join("");
    link.download = `agents${suffix}-${format(new Date(), "yyyy-MM-dd")}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="p-4 sm:p-6 space-y-5 portal-page portal-v2-page min-w-0">
      <div className="flex items-center justify-between portal-page-header portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
        <div>
          <p className="portal-v2-eyebrow">People &amp; membership</p>
          <h1 className="text-2xl font-bold text-foreground">Agent CRM</h1>
          <p className="text-muted-foreground text-sm mt-0.5">{(agents as AgentRow[]).length} registered agents</p>
        </div>
        {canViewSecurityProgress && (
          <Button asChild variant="outline" size="sm" className="gap-2">
            <Link href="/crm/agents/security-rollout"><Shield size={14} />Security rollout</Link>
          </Button>
        )}
        <Button variant="outline" size="sm" className="gap-2" onClick={exportCsv} disabled={filtered.length === 0}>
          <Download size={14} />
          Export CSV ({filtered.length})
        </Button>
        <SyncGcButton onSynced={refetch} />
      </div>

      <section aria-label="Agent directory" className="portal-v2-section">
      <div className="portal-v2-section-head"><div><h2 className="text-base font-semibold">Agent directory</h2><p className="text-sm text-muted-foreground">Find a record, then open its profile to work.</p></div></div>
      <div className="p-4 border-b space-y-3">
      {/* Filters */}
      <div className="flex gap-3 flex-wrap portal-filters" role="search" aria-label="Filter agents">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search name, email, agent ID, business name..."
            aria-label="Search agents"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            className="pl-9"
          />
        </div>
        <CrmMultiSelect label="Membership" options={CRM_MEMBERSHIP_OPTIONS} selected={membershipFilters} onChange={values => { setMembershipFilters(values); setPage(1); }} />
        <CrmMultiSelect label="Status" options={CRM_STATUS_OPTIONS} selected={statusFilters} onChange={values => { setStatusFilters(values); setPage(1); }} />
        {canFilterTrailblazers && (
          <label className="flex min-h-10 items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm">
            <input type="checkbox" checked={trailblazersOnly} disabled={agentsLoading || agentsError}
              onChange={event => { setTrailblazersOnly(event.target.checked); setPage(1); }}
              className="h-4 w-4 accent-primary" />
            Trailblazers only
          </label>
        )}
        <Button variant="ghost" disabled={!hasFilters} onClick={clearFilters}>Clear filters</Button>
      </div>
      <div className="space-y-1 text-xs text-muted-foreground">
        <p role="status" aria-live="polite">{agentsLoading ? "Loading registered agents…" : agentsError ? "Agent count unavailable" : `${filtered.length} of ${agents.length} agents match · Showing ${filtered.length ? pageStart + 1 : 0}–${Math.min(pageStart + CRM_PAGE_SIZE, filtered.length)}`}</p>
        {(membershipSummary || statusSummary) && <p className="text-foreground">{[membershipSummary && `Membership: (${membershipSummary})`, statusSummary && `Status: (${statusSummary})`].filter(Boolean).join(" AND ")}</p>}
        <p>OR within each filter; AND between filters and search. Active excludes paused, in-notice, suspended and cancelled agents.</p>
        {teamsLoading && <p>Loading current team memberships…</p>}
        {teamsError && <p>Team memberships unavailable; using saved CRM memberships. <button type="button" className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring" onClick={() => void refetchTeams()}>Retry team memberships</button></p>}
      </div>

      </div>
      {/* Table */}
      <Card className="portal-panel">
        <CardContent className="p-0">
          <div className="portal-table-scroll"><Table className="min-w-[640px]">
            <TableHeader>
              <TableRow>
                <TableHead>Agent</TableHead>
                <TableHead>Agent ID</TableHead>
                <TableHead>JLT Email</TableHead>
                <TableHead>Membership</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Region</TableHead>
                <TableHead>Tags</TableHead>
                <TableHead className="w-16"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agentsLoading ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-12 text-center text-muted-foreground">
                    <RefreshCw className="mx-auto mb-2 h-7 w-7 animate-spin opacity-45" />
                    <p>Loading registered agents…</p>
                  </TableCell>
                </TableRow>
              ) : agentsError ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-12 text-center">
                    <div className="mx-auto max-w-md rounded-xl border border-destructive/30 bg-destructive/5 px-5 py-4">
                      <p className="font-medium text-foreground">The CRM list could not be loaded.</p>
                      <p className="mt-1 text-sm text-muted-foreground">No agent records have been removed. Please retry the list.</p>
                      <Button size="sm" variant="outline" className="mt-3" onClick={() => void refetch()} disabled={agentsFetching}>
                        <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${agentsFetching ? "animate-spin" : ""}`} />
                        {agentsFetching ? "Retrying…" : "Retry CRM list"}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ) : filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-12 text-muted-foreground">
                    <UserCheck className="h-8 w-8 mx-auto mb-2 opacity-30" />
                    <p>No agents found</p>
                  </TableCell>
                </TableRow>
              ) : (
                pagedAgents.map((agent) => (
                  <TableRow
                    key={agent.id}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => { setSelectedAgent(agent); setSheetOpen(true); }}
                  >
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{agent.name ?? "—"}</span>
                        <TrailblazerBadge tags={agent.tags} />
                        {failedPaymentUserIds.has(agent.id) && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-100 text-red-700">
                            <CreditCard size={9} /> Payment Outstanding
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">{agent.email}</div>
                      {agent.crmProfile?.businessName && (
                        <div className="text-xs text-muted-foreground italic">{agent.crmProfile.businessName}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      {agent.crmProfile?.uniqueAgentId
                        ? <Badge variant="outline" className="font-mono text-xs">{agent.crmProfile.uniqueAgentId}</Badge>
                        : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    <TableCell className="text-sm">{agent.crmProfile?.jltEmail ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="text-xs" title={currentCrmMembership(agent, teams).source === "team" ? "Current linked team membership" : "Saved CRM membership"}>{currentCrmMembership(agent, teams).label}</Badge>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={currentCrmStatus(agent)} />
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{agent.crmProfile?.ukRegion ?? "—"}</TableCell>
                    <TableCell>
                      <div className="flex gap-1 flex-wrap max-w-[160px]">
                        {agent.tags.slice(0, 3).map((tag) => <Badge key={tag} variant="outline" className="text-xs">{tag}</Badge>)}
                        {agent.tags.length > 3 && <span className="text-xs text-muted-foreground">+{agent.tags.length - 3}</span>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setSelectedAgent(agent); setSheetOpen(true); }}>
                        View
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table></div>
        </CardContent>
      </Card>

      {!agentsLoading && !agentsError && pageCount > 1 && (
        <nav aria-label="Agent list pagination" className="flex items-center justify-end gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <Button variant="outline" size="sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous page</Button>
          <span className="text-sm text-muted-foreground">Page {currentPage} of {pageCount}</span>
          <Button variant="outline" size="sm" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next page</Button>
        </nav>
      )}

      </section>

      {selectedAgent && (
        <AgentCrmSheet
          key={`${selectedAgent.id}:${sheetOpen}`}
          agent={selectedAgent}
          open={sheetOpen}
          initialSection={selectedAgent.id === requestedAgentId ? requestedSection : "overview"}
          onClose={closeProfile}
          onRefresh={() => { void refetch(); void refetchTeams(); }}
          onLoginEmailChanged={(targetId, email) => {
            setSelectedAgent(current => current?.id === targetId ? { ...current, email } : current);
            void refetch();
          }}
          onMerged={(primaryId) => {
            setSheetOpen(false);
            setSelectedAgent(null);
            // The merge dialog refreshed the list; the existing deep-link effect opens the primary.
            setLocation(`/crm/agents?agent=${primaryId}`, { replace: true });
          }}
        />
      )}
    </div>
  );
}


// ─── Agent CRM Sheet ──────────────────────────────────────────────────────────

function OverviewMetric({ label, value, detail, tone = "default" }: { label: string; value: React.ReactNode; detail?: React.ReactNode; tone?: "default" | "warning" | "danger" | "success" }) {
  const tones = {
    default: "border-border bg-card",
    warning: "border-amber-200 bg-amber-50/70",
    danger: "border-rose-200 bg-rose-50/70",
    success: "border-emerald-200 bg-emerald-50/70",
  };
  return (
    <div className={`rounded-xl border p-3 ${tones[tone]}`}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="mt-1 text-sm font-semibold leading-5">{value}</div>
      {detail && <div className="mt-1 text-xs leading-4 text-muted-foreground">{detail}</div>}
    </div>
  );
}

function formatCrmDate(value: Date | string | null | undefined, includeTime = false) {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(new Date(value));
}

function formatCrmCurrency(value: number | string | null | undefined) {
  const amount = Number(value ?? 0);
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(Number.isFinite(amount) ? amount : 0);
}

function OverviewSection({ title, description, action, children }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-sm sm:p-5 portal-panel">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="font-semibold">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function SnapshotStatus({ value }: { value: string }) {
  const label = value.replaceAll("_", " ");
  const tone = value === "completed" || value === "feedback_acknowledged"
    ? "bg-emerald-100 text-emerald-800"
    : value === "awaiting_marking" || value === "review" || value === "feedback_pending"
      ? "bg-amber-100 text-amber-800"
      : value === "needs_revision"
        ? "bg-rose-100 text-rose-800"
        : "bg-muted text-muted-foreground";
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${tone}`}>{label}</span>;
}

function AgentCallSnapshot({ userId, onNavigate }: { userId: number; onNavigate: (section: CrmAgentRecordSection) => void }) {
  const { data, isLoading, isError, refetch } = trpc.crm.agentCrm.getCallSnapshot.useQuery({ userId });
  if (isLoading) return <div className="mt-4 grid gap-3 md:grid-cols-4 min-w-0">{[1, 2, 3, 4].map((item) => <div key={item} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>;
  if (isError || !data) return <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p className="font-semibold">The 1:1 call snapshot could not be loaded.</p><Button size="sm" variant="outline" className="mt-2" onClick={() => void refetch()}>Retry snapshot</Button></div>;

  const academy = data.academy;
  const actions = data.actions;
  const attention = academy.counts.awaitingMarking + academy.counts.feedbackPending + actions.counts.awaitingReview + actions.counts.needsRevision + data.engagement.openCases.length;
  return (
    <section className="mt-4 rounded-2xl border border-[#D9EFEC]/55 p-4 shadow-sm sm:p-5 bg-[#E6F4F1]">
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div><p className="text-xs font-semibold uppercase tracking-[.16em] text-[#25736F]">1:1 call snapshot</p><h3 className="mt-1 text-lg font-bold">Learning, accountability and relationship context</h3><p className="mt-1 max-w-3xl text-sm text-muted-foreground">A concise live brief for the conversation. It shows outcomes and operational status, not assessment answers or uploaded evidence.</p></div>
        <div className={`w-fit rounded-full px-3 py-1 text-xs font-bold ${attention ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"}`}>{attention ? `${attention} item${attention === 1 ? "" : "s"} to discuss` : "No current learning or engagement attention"}</div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4 min-w-0 portal-form-grid">
        <OverviewMetric label="Academy courses" value={`${academy.counts.inProgress} in progress`} detail={`${academy.counts.completed} completed`} tone={academy.counts.inProgress ? "default" : "success"} />
        <OverviewMetric label="Assessment attention" value={academy.counts.awaitingMarking ? `${academy.counts.awaitingMarking} awaiting marking` : "No marking queue"} detail={academy.counts.feedbackPending ? `${academy.counts.feedbackPending} feedback acknowledgement${academy.counts.feedbackPending === 1 ? "" : "s"} pending` : `${academy.counts.feedbackAcknowledged} feedback item${academy.counts.feedbackAcknowledged === 1 ? "" : "s"} acknowledged`} tone={academy.counts.awaitingMarking || academy.counts.feedbackPending ? "warning" : "success"} />
        <OverviewMetric label="Academy Actions" value={actions.counts.awaitingReview ? `${actions.counts.awaitingReview} awaiting review` : `${actions.counts.completed} approved`} detail={actions.counts.needsRevision ? `${actions.counts.needsRevision} needs an update` : `${actions.counts.assigned} currently assigned`} tone={actions.counts.awaitingReview || actions.counts.needsRevision ? "warning" : "default"} />
        <OverviewMetric label="Engagement" value={data.engagement.openCases.length ? `${data.engagement.openCases.length} open case${data.engagement.openCases.length === 1 ? "" : "s"}` : "No open case"} detail={data.engagement.openCases[0]?.nextFollowUpAt ? `Next follow-up: ${formatCrmDate(data.engagement.openCases[0].nextFollowUpAt)}` : data.engagement.openCases[0]?.riskReason ?? "No current support case"} tone={data.engagement.openCases.length ? "warning" : "success"} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2 min-w-0">
        <div className="rounded-xl border bg-background/90 p-4"><div className="flex items-start justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch"><div><p className="font-semibold">Academy & accountability</p><p className="mt-0.5 text-xs text-muted-foreground">Latest assessment outcomes and Action activity.</p></div><Button size="sm" variant="ghost" onClick={() => onNavigate("academy")}>Open Academy</Button></div><div className="mt-3 space-y-2">{[...academy.recentAssessments.map((item) => ({ kind: "Assessment", title: `${item.courseTitle} · ${item.lessonTitle}`, date: item.gradedAt ?? item.takenAt, status: item.status, detail: item.score === null ? "Score awaiting staff review" : `${item.score}%${item.passed === true ? " · passed" : item.passed === false ? " · needs attention" : ""}` })), ...actions.recent.map((item) => ({ kind: "Action", title: item.title, date: item.reviewedAt ?? item.submittedAt ?? item.completedAt ?? item.dueAt, status: item.status, detail: `${item.courseTitle ? `${item.courseTitle}${item.courseWeek ? ` · Week ${item.courseWeek}` : ""} · ` : ""}${item.dueAt ? `due ${formatCrmDate(item.dueAt)}` : "no due date"}` }))].sort((a, b) => new Date(b.date ?? 0).getTime() - new Date(a.date ?? 0).getTime()).slice(0, 6).map((item, index) => <div key={`${item.kind}-${index}`} className="flex gap-3 rounded-lg border bg-muted/20 p-3"><div className="mt-0.5 rounded-md bg-muted p-1.5">{item.kind === "Assessment" ? <GraduationCap size={14} /> : <ClipboardCheck size={14} />}</div><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2 portal-filters"><p className="truncate text-sm font-medium">{item.title}</p><SnapshotStatus value={item.status} /></div><p className="mt-1 text-xs text-muted-foreground">{item.kind} · {item.detail}</p></div><p className="shrink-0 text-right text-[11px] text-muted-foreground">{formatCrmDate(item.date)}</p></div>)}{academy.recentAssessments.length === 0 && actions.recent.length === 0 && <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No Academy assessment or Action history is recorded yet.</p>}</div></div>
        <div className="rounded-xl border bg-background/90 p-4"><div className="flex items-start justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch"><div><p className="font-semibold">Relationship & engagement</p><p className="mt-0.5 text-xs text-muted-foreground">Latest CRM notes and logged engagement conversations.</p></div><Button size="sm" variant="ghost" onClick={() => onNavigate("relationship")}>Open relationship</Button></div><div className="mt-3 space-y-2">{[...data.notes.map((item) => ({ kind: "CRM note", title: item.content, detail: item.authorName ?? "Staff", date: item.createdAt })), ...data.engagement.recent.map((item) => ({ kind: item.channel, title: item.summary, detail: `${item.caseStatus.replaceAll("_", " ")} · ${item.riskReason}`, date: item.occurredAt }))].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 6).map((item, index) => <div key={`${item.kind}-${index}`} className="flex gap-3 rounded-lg border bg-muted/20 p-3"><div className="mt-0.5 rounded-md bg-muted p-1.5"><HandHeart size={14} /></div><div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch"><p className="text-xs font-semibold capitalize text-muted-foreground">{item.kind}</p><p className="shrink-0 text-[11px] text-muted-foreground">{formatCrmDate(item.date, true)}</p></div><p className="mt-1 line-clamp-2 text-sm leading-5">{item.title}</p><p className="mt-1 text-xs text-muted-foreground">{item.detail}</p></div></div>)}{data.notes.length === 0 && data.engagement.recent.length === 0 && <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">No relationship notes or engagement conversations are recorded yet.</p>}</div></div>
      </div>
    </section>
  );
}

function AgentOverviewTab({ agent, profile, onNavigate }: { agent: AgentRow; profile: CrmProfile | null; onNavigate: (section: CrmAgentRecordSection) => void }) {
  const { data, isLoading, isError, refetch } = trpc.crm.agentCrm.getOverview.useQuery({ userId: agent.id });
  if (isLoading) return <div className="grid gap-4 lg:grid-cols-2 min-w-0">{[1, 2, 3, 4].map((item) => <div key={item} className="h-44 animate-pulse rounded-2xl bg-muted" />)}</div>;
  if (isError || !data) return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
      <p className="font-semibold text-amber-950">The at-a-glance CRM record could not be loaded.</p>
      <p className="mt-1 text-sm text-amber-900/80">Your detailed record sections are still available below.</p>
      <Button size="sm" variant="outline" className="mt-3" onClick={() => void refetch()}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Retry overview</Button>
    </div>
  );

  const paymentEvent = data.directDebit.latestPaymentEvent;
  const paymentState = data.directDebit.paymentState;
  const failureCount = Number(paymentState.account?.failedAttempts ?? 0);
  const currentCourse = data.academy.latestEnrollment;
  const courseOverdue = !!currentCourse?.dueDate && !["completed", "waived"].includes(currentCourse.status) && new Date(currentCourse.dueDate) < new Date();
  const correspondenceLabel = data.contact.correspondenceKind
    ? `${data.contact.correspondenceKind[0].toUpperCase()}${data.contact.correspondenceKind.slice(1)} email selected for correspondence`
    : "Portal login email used for correspondence";
  const correspondenceEmail = data.contact.correspondenceEmail ?? agent.email ?? "No correspondence email recorded";
  const attentionItems = [
    data.membership.paymentExempt ? { key: "exempt", label: "Payment exempt", tone: "warning" as const } : null,
    (paymentState.account?.outstandingCount ?? 0) > 0 ? { key: "failure", label: `${paymentState.account!.outstandingCount} unpaid membership payment(s) · ${failureCount} failed attempts`, tone: "danger" as const } : null,
    !paymentState.verified ? { key: "sync", label: "Payment health unverified — reconciliation needs checking", tone: "warning" as const } : null,
    !data.directDebit.mandate && !data.membership.paymentExempt ? { key: "mandate", label: "No Direct Debit mandate", tone: "danger" as const } : null,
    data.membership.inContract ? { key: "contract", label: "In Contract — commission hold", tone: "danger" as const } : null,
    data.engagement ? { key: "engagement", label: "Open engagement case", tone: "warning" as const } : null,
    courseOverdue ? { key: "academy", label: "Academy course overdue", tone: "warning" as const } : null,
  ].filter(Boolean) as Array<{ key: string; label: string; tone: "warning" | "danger" }>;

  return (
    <div className="space-y-4 pb-8">
      <div className="rounded-2xl border border-[#D9EFEC]/55 p-4 sm:p-5 bg-[#E6F4F1]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.16em] text-[#25736F]">Agent overview</p>
            <h2 className="mt-1 text-xl font-bold">Everything staff need first</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Contact, membership health and the latest relationship context. Open a detailed section only when you need to act.</p>
          </div>
          <Button size="sm" variant="outline" className="w-fit" onClick={() => onNavigate("record-history")}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit profile</Button>
        </div>
        {attentionItems.length ? (
          <div className="mt-4 flex flex-wrap gap-2 portal-filters">
            {attentionItems.map((item) => <span key={item.key} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.tone === "danger" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`}>{item.label}</span>)}
          </div>
        ) : <p className="mt-4 text-sm font-medium text-emerald-800">No immediate membership, payment, engagement or training attention is recorded.</p>}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] min-w-0 portal-v2-workspace">
        <div className="space-y-4 min-w-0 portal-v2-main">
        <OverviewSection title="Contact & business" description="The selected correspondence route is shown first." action={<Button size="sm" variant="ghost" onClick={() => onNavigate("record-history")}>Full profile</Button>}>
          <div className="grid gap-3 sm:grid-cols-2 min-w-0 portal-form-grid">
            <OverviewMetric label="Correspondence" value={correspondenceEmail} detail={correspondenceLabel} />
            <OverviewMetric label="Mobile" value={data.contact.mobile ?? "Not recorded"} detail={data.contact.ukRegion ?? "Region not recorded"} />
            <OverviewMetric label="Business" value={profile?.businessName ?? "Not recorded"} detail={profile?.retailerCode ? `Retailer code: ${profile.retailerCode}` : "No retailer code recorded"} />
            <OverviewMetric label="Joined JLT" value={formatCrmDate(data.membership.dateJoined)} detail={profile?.uniqueAgentId ? `Agent ID: ${profile.uniqueAgentId}` : "No Agent ID assigned"} />
          </div>
          {(data.contact.jltEmail || data.contact.personalEmail || data.contact.businessEmail) && <p className="mt-3 text-xs text-muted-foreground">Other saved addresses: {[data.contact.jltEmail, data.contact.personalEmail, data.contact.businessEmail].filter(Boolean).join(" · ")}</p>}
        </OverviewSection>

        <OverviewSection title="Relationship context" description="Latest CRM note and any open engagement case; the two records are not artificially deduplicated." action={<Button size="sm" variant="ghost" onClick={() => onNavigate("relationship")}>Open relationship</Button>}>
          <div className="grid gap-3 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div className="rounded-xl border bg-muted/20 p-3">
              <p className="text-xs font-semibold text-muted-foreground">Latest CRM note</p>
              {data.latestNote ? <><p className="mt-2 line-clamp-3 text-sm leading-5">{data.latestNote.content}</p><p className="mt-2 text-xs text-muted-foreground">{data.latestNote.authorName ?? "Staff"} · {formatCrmDate(data.latestNote.createdAt, true)}</p></> : <p className="mt-2 text-sm text-muted-foreground">No CRM notes recorded yet.</p>}
            </div>
            <div className="rounded-xl border bg-muted/20 p-3">
              <p className="text-xs font-semibold text-muted-foreground">Engagement</p>
              {data.engagement ? <><p className="mt-2 text-sm font-medium capitalize">{data.engagement.activeCase.status} · {data.engagement.activeCase.riskReason}</p><p className="mt-1 text-xs text-muted-foreground">Owner: {data.engagement.activeCase.ownerName ?? "Not assigned"} · Follow-up: {formatCrmDate(data.engagement.activeCase.nextFollowUpAt)}</p>{data.engagement.latestInteraction && <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">Latest {data.engagement.latestInteraction.channel}: {data.engagement.latestInteraction.summary}</p>}</> : <p className="mt-2 text-sm text-muted-foreground">No open engagement case.</p>}
            </div>
          </div>
        </OverviewSection>

        </div>
        <aside aria-label="Membership and operational context" className="space-y-4 min-w-0 portal-v2-rail">
        <OverviewSection title="Membership & payment health" description="Mandate, subscription and payment events are deliberately shown as different things." action={<Button size="sm" variant="ghost" onClick={() => onNavigate("membership-payments")}>Open payments</Button>}>
          <div className="grid gap-3 sm:grid-cols-2 min-w-0 portal-form-grid">
            <OverviewMetric label="Membership" value={data.membership.tier ?? "Not set"} detail={data.membership.monthlySub ? `${data.membership.monthlySub} monthly subscription` : "Monthly subscription not set"} />
            <OverviewMetric label="Direct Debit mandate" value={data.membership.paymentExempt ? "Payment exempt" : data.directDebit.mandate?.status ?? "No mandate recorded"} detail={data.directDebit.mandate?.preferredPaymentDay ? `Preferred day: ${data.directDebit.mandate.preferredPaymentDay} of month` : "A mandate is bank authority, not proof of payment"} tone={data.membership.paymentExempt ? "warning" : data.directDebit.mandate?.status === "active" ? "success" : "danger"} />
            <OverviewMetric label="Subscription" value={data.directDebit.subscription ? `${formatCrmCurrency(Number(data.directDebit.subscription.amount) / 100)} / month` : "No active or paused subscription"} detail={data.directDebit.subscription ? `${data.directDebit.subscription.status} · recorded next charge: ${data.directDebit.subscription.nextChargeDate ?? "not available"}` : "Open Direct Debit to review history"} tone={data.directDebit.subscription?.status === "active" ? "success" : "default"} />
            <OverviewMetric label="Latest provider event" value={paymentEvent ? `${paymentEvent.eventType.replaceAll("_", " ")}` : "No event recorded"} detail={paymentEvent ? `${formatCrmDate(paymentEvent.occurredAt, true)}${paymentEvent.amount ? ` · ${formatCrmCurrency(Number(paymentEvent.amount) / 100)}` : ""}${paymentEvent.failureDescription ? ` · ${paymentEvent.failureDescription}` : ""}` : "Payment history is available in Direct Debit"} tone={failureCount > 0 ? "danger" : "default"} />
          </div>
          <p className={`mt-3 rounded-lg px-3 py-2 text-xs ${(paymentState.account?.outstandingCount ?? 0) > 0 ? "bg-rose-50 text-rose-800" : "bg-muted text-muted-foreground"}`}>
            {!paymentState.verified ? paymentState.syncError ?? "Current payment health has not yet been verified by a complete provider reconciliation." : (paymentState.account?.outstandingCount ?? 0) > 0 ? `Current unpaid payments: ${paymentState.account!.outstandingCount}. Failed attempts: ${failureCount}.` : "No unpaid membership instalments remain in the reconciled ledger. Historical failure events are preserved below; account access is managed separately."}
          </p>
        </OverviewSection>

        <OverviewSection title="Team, Academy & operations" description="A concise snapshot; detailed work remains in its own section.">
          <div className="grid gap-3 sm:grid-cols-3 min-w-0">
            <OverviewMetric label="Team" value={data.team?.name ?? "Not in a team"} detail={data.team ? `${data.team.members.length} member${data.team.members.length === 1 ? "" : "s"} · ${data.team.members.map((member) => member.name ?? member.email).join(", ")}` : "Create or manage a team in Relationship"} />
            <OverviewMetric label="Academy" value={data.academy.access?.status === "active" ? data.academy.latestEnrollment?.courseTitle ?? "Access active" : data.academy.access?.status === "revoked" ? "Access revoked" : "No access record"} detail={data.academy.latestEnrollment ? `${data.academy.latestEnrollment.status.replaceAll("_", " ")}${data.academy.latestEnrollment.dueDate ? ` · due ${formatCrmDate(data.academy.latestEnrollment.dueDate)}` : ""}` : "Open Academy for learning detail"} tone={courseOverdue ? "warning" : "default"} />
            <OverviewMetric label="Portal activity" value={`${data.activity.bookingCount} booking${data.activity.bookingCount === 1 ? "" : "s"}`} detail={data.activity.lastBooking ? `Latest: ${data.activity.lastBooking.clientName ?? "Booking"} · ${formatCrmDate(data.activity.lastBooking.createdAt)}` : `No booking recorded · ${formatCrmCurrency(data.activity.commissionOutstanding)} commission outstanding`} />
          </div>
        </OverviewSection>
        </aside>
      </div>
      <section aria-label="Recent conversations and call preparation" className="space-y-4">
        <StaffCallCrmHistory agentId={agent.id} />
        <AgentCallSnapshot userId={agent.id} onNavigate={onNavigate} />
      </section>
    </div>
  );
}

export function AgentCrmSheet({ agent, open, onClose, onRefresh, onMerged, onLoginEmailChanged, initialSection = "overview" }: {
  agent: AgentRow; open: boolean; onClose: () => void; onRefresh: () => void; onMerged?: (primaryId: number) => void; onLoginEmailChanged?: (targetId: number, email: string) => void; initialSection?: CrmAgentRecordSection;
}) {
  const { user, loading: recognitionLoading, error: recognitionError } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";
  const isSuperAdmin = user?.role === "super_admin";
  const [mergeOpen, setMergeOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [activeSection, setActiveSection] = useState<CrmAgentRecordSection>("overview");
  const { data: crmData, refetch: refetchCrm, isLoading: crmLoading, isError: crmError } = trpc.crm.agentCrm.get.useQuery(
    { userId: agent.id },
    { enabled: open, retry: 1, retryDelay: 1500, placeholderData: (prev: any) => prev }
  );
  function refresh() { refetchCrm(); onRefresh(); }
  const detailedTagsLoaded = !crmLoading && !crmError && Array.isArray(crmData?.tags);
  const recognitionTags = loadedCrmTags(agent.tags, crmData?.tags, detailedTagsLoaded);
  const canWriteRecognition = !recognitionLoading && !recognitionError && canManageTrailblazer(user) && detailedTagsLoaded;

  const deleteRecord = trpc.crm.agentCrm.deleteRecord.useMutation({
    onSuccess: () => {
      toast.success(`CRM record for ${agent.name} deleted`);
      setConfirmDelete(false);
      onClose();
      onRefresh();
    },
    onError: (e) => toast.error(e.message),
  });

  // Fall back to the list-level crmProfile while the detailed query is loading
  const profile = (crmData?.profile ?? agent.crmProfile) as CrmProfile | null ?? null;

  const [orbitChecked, setOrbitChecked] = useState<boolean | null>(null);
  // Sync local state from server when profile loads
  useEffect(() => {
    if (profile !== null && orbitChecked === null) {
      setOrbitChecked(!!profile?.orbitEnabled);
    }
  }, [profile]);
  // Reset local state when sheet closes
  useEffect(() => {
    if (!open) setOrbitChecked(null);
  }, [open]);
  useEffect(() => {
    if (open) setActiveSection(initialSection);
  }, [agent.id, open, initialSection]);

  const toggleOrbitAccess = trpc.crm.agentCrm.toggleOrbitAccess.useMutation({
    onSuccess: (data) => {
      toast.success(data.orbitEnabled ? "Orbit access enabled" : "Orbit access disabled");
      setOrbitChecked(data.orbitEnabled);
      refresh();
    },
    onError: (e) => {
      toast.error(e.message);
      // Revert local state on error
      setOrbitChecked(!!profile?.orbitEnabled);
    },
  });

  const activatePortal = trpc.users.activatePortalAccess.useMutation({
    onSuccess: () => {
      toast.success(`Portal access activated for ${agent.name}`);
      onRefresh();
    },
    onError: (e) => toast.error(e.message),
  });

  const isOnboarding = agent.portalStatus === "onboarding";

  return (
    <>
    <Sheet open={open} onOpenChange={(v) => !v && !mergeOpen && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-6xl overflow-y-auto p-0 max-h-[100dvh] min-w-0">
        {/* Header */}
        <div className="sticky top-0 z-10 shrink-0 bg-background border-b px-4 py-4 pr-14 sm:pl-6">
          <Button
            type="button"
            variant="outline"
            className="mb-3 min-h-11 max-w-full whitespace-normal text-left"
            disabled={mergeOpen}
            onClick={() => !mergeOpen && onClose()}
          >
            <X className="h-4 w-4" aria-hidden="true" />
            Back to agents
          </Button>
          <div className="flex items-start justify-between gap-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <div className="min-w-0">
              <SheetTitle className="text-xl font-bold truncate">{agent.name}</SheetTitle>
              <p className="text-sm text-muted-foreground mt-0.5 truncate">{agent.email}</p>
              <div className="flex items-center gap-2 mt-2 flex-wrap portal-filters">
                {profile?.uniqueAgentId && (
                  <Badge variant="outline" className="font-mono text-xs">{profile.uniqueAgentId}</Badge>
                )}
                <StatusBadge status={profile?.agentStatus} />
                <TrailblazerBadge tags={recognitionTags} />
                {profile?.membershipTier && (
                  <Badge variant="secondary" className="text-xs">{profile.membershipTier}</Badge>
                )}
                {isOnboarding ? (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                    Onboarding
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">
                    Portal Active
                  </span>
                )}
                {/* Orbit beta access badge */}
                {profile?.orbitEnabled ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-violet-100 text-violet-800">
                    <Zap size={10} /> Orbit Access
                  </span>
                ) : null}
                {/* Payment exempt badge */}
                {crmData?.paymentExempt && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800" title={crmData.paymentExemptReason ?? "Payment exempt"}>
                    <ShieldOff size={10} /> Payment Exempt
                  </span>
                )}
                {profile?.inContract && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-100 text-rose-800" title="Commission is held until the agent's final client has returned from travel">
                    <FileSignature size={10} /> In Contract
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Error banner when detailed query fails — only show if error AND not yet successfully loaded */}
        {crmError && !crmLoading && !crmData && (
          <div className="mx-6 mt-3 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
            <span className="flex-1">Could not load full profile data — showing cached data. Some fields may be incomplete.</span>
            <button onClick={() => refetchCrm()} className="shrink-0 font-medium underline hover:no-underline">Retry</button>
          </div>
        )}

        {/* Global record actions */}
        <div className="px-6 pt-4">
          {/* Portal access + delete actions */}
          <div className="flex justify-between items-center mb-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <div className="flex items-center gap-4">
              {/* Activate Portal Access — shown when agent is still in onboarding */}
              {isOnboarding ? (
                <Button
                  size="sm"
                  className="h-7 text-xs gap-1.5"
                  style={{ background: "#25736F", color: "#FFFFFF" }}
                  disabled={activatePortal.isPending}
                  onClick={() => activatePortal.mutate({ userId: agent.id })}
                >
                  <UserCheck size={12} />
                  {activatePortal.isPending ? "Activating..." : "Activate Portal Access"}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Portal access is active</span>
              )}
              {/* Orbit beta access toggle */}
              <div className="flex items-center gap-2">
                <Switch
                  id="orbit-toggle"
                  checked={orbitChecked ?? !!profile?.orbitEnabled}
                  disabled={toggleOrbitAccess.isPending}
                  onCheckedChange={(checked) => {
                    setOrbitChecked(checked);
                    toggleOrbitAccess.mutate({ userId: agent.id, enabled: checked });
                  }}
                />
                <label htmlFor="orbit-toggle" className="text-xs text-muted-foreground flex items-center gap-1 cursor-pointer select-none">
                  <Zap size={11} className={(orbitChecked ?? !!profile?.orbitEnabled) ? "text-violet-600" : ""} />
                  Orbit Access
                </label>
              </div>
            </div>
            {/* Delete record — admin only */}
            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 portal-filters">
              {isSuperAdmin && (
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setMergeOpen(true)}>
                  Merge duplicate
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs border-red-300 text-red-600 hover:bg-red-50 gap-1.5"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={12} />
                Delete CRM Record
              </Button>
              </div>
            )}
          </div>
          <div className="mt-4 grid gap-5 pb-8 lg:grid-cols-[12rem_minmax(0,1fr)] min-w-0">
            <AgentRecordNavigation activeSection={activeSection} onSelect={setActiveSection} />
            <div className="min-w-0">
              {activeSection === "overview" && <AgentOverviewTab agent={agent} profile={profile} onNavigate={setActiveSection} />}
              {open && activeSection === "security" && <AgentSecurityTab
                actor={!recognitionLoading && !recognitionError ? user : null}
                target={{ id: agent.id, name: agent.name, email: agent.email, role: "agent", isActive: agent.isActive, portalStatus: agent.portalStatus }}
                onClose={() => setActiveSection("overview")}
                onLoginEmailChanged={(email) => {
                  onLoginEmailChanged?.(agent.id, email);
                  void refetchCrm();
                }}
              />}
              {activeSection === "relationship" && (
                <RecordDetailGroup title="Relationship" description="Communications, relationship context and team membership." defaultValue={["notes"]}>
                  <RecordDetailPanel value="notes" label="CRM notes" description="Read and add the agent’s relationship notes."><AgentNotesTab userId={agent.id} /></RecordDetailPanel>
                  <RecordDetailPanel value="engagement" label="Engagement" description="Check-ins, follow-ups and at-risk support."><AgentEngagementTab userId={agent.id} /></RecordDetailPanel>
                  <RecordDetailPanel value="emails" label="Portal emails" description="Recent portal email delivery history."><AgentEmailsTab userId={agent.id} /></RecordDetailPanel>
                  <RecordDetailPanel value="team" label="Team membership" description="Team details and other members."><TeamTab userId={agent.id} profile={profile} onRefresh={refresh} /></RecordDetailPanel>
                  <RecordDetailPanel value="tags" label="Tags" description="CRM segmentation labels."><TagsTab userId={agent.id} tags={recognitionTags} canWrite={canWriteRecognition} onRefresh={refresh} /></RecordDetailPanel>
                </RecordDetailGroup>
              )}
              {activeSection === "membership-payments" && (
                <RecordDetailGroup title="Membership & payments" description="Direct Debit authority, recurring instruction, payment history and reimbursement bank details." defaultValue={["direct-debit"]}>
                  <RecordDetailPanel value="direct-debit" label="Direct Debit & payment history" description="Mandate, subscription, provider event history and explicit live collection schedule."><DirectDebitTab userId={agent.id} mandate={null} paymentExempt={crmData?.paymentExempt ?? false} paymentExemptReason={crmData?.paymentExemptReason ?? null} /></RecordDetailPanel>
                  {isAdmin && <RecordDetailPanel value="payment-followups" label="Payment chasing & follow-ups" description="Private staff contact notes, ownership and the next action. Logging contact never sends an agent a message."><PaymentFollowupPanel key={agent.id} userId={agent.id} /></RecordDetailPanel>}
                  <RecordDetailPanel value="bank" label="Commission & reimbursement bank details" description="Separate from the bank account used for Direct Debit."><BankDetailsTab userId={agent.id} profile={profile} onRefresh={refresh} /></RecordDetailPanel>
                  <RecordDetailPanel value="fnf" label="Friends & Family vouchers" description="F&F allocation and redemption administration."><FnfVoucherAdminTab userId={agent.id} agentName={agent.name ?? ""} /></RecordDetailPanel>
                </RecordDetailGroup>
              )}
              {activeSection === "academy" && <AcademyTab userId={agent.id} />}
              {activeSection === "operations" && (
                <RecordDetailGroup title="Operations" description="Onboarding readiness and supplier access administration." defaultValue={isOnboarding ? ["onboarding"] : []}>
                  <RecordDetailPanel value="onboarding" label="Onboarding checklist" description="Controlled portal-access and onboarding hand-off tasks."><AdminOnboardingChecklistTab userId={agent.id} agentName={agent.name ?? ""} agentEmail={agent.email ?? ""} paymentExempt={crmData?.paymentExempt ?? false} open={open} onRefresh={refresh} /></RecordDetailPanel>
                  <RecordDetailPanel value="suppliers" label="Supplier access" description="Supplier-portal access recorded for this agent."><CrmSupplierAccess key={agent.id} userId={agent.id} supplierLogins={crmData?.supplierLogins ?? []} onRefresh={refresh} /></RecordDetailPanel>
                </RecordDetailGroup>
              )}
              {activeSection === "record-history" && (
                <RecordDetailGroup title="Record & history" description="Editable profile data, legal evidence and operational activity history." defaultValue={["profile"]}>
                  <RecordDetailPanel value="profile" label="Contact, membership & profile" description="Edit the CRM record and agent status."><ProfileTab userId={agent.id} profile={profile} supplierLogins={crmData?.supplierLogins ?? []} onRefresh={refresh} /></RecordDetailPanel>
                  <RecordDetailPanel value="activity" label="Bookings & operational activity" description="Bookings, commissions, refunds and reimbursements."><ActivityTab userId={agent.id} /></RecordDetailPanel>
                  <RecordDetailPanel value="documents" label="Documents & contract evidence" description="Uploaded identity documents and contract signing evidence."><DocsTab key={agent.id} userId={agent.id} profile={profile} contractData={crmData?.contractData ?? null} onRefresh={refresh} /></RecordDetailPanel>
                  <RecordDetailPanel value="status-history" label="Status history" description="Agent-status changes and recorded reasons."><StatusHistoryTab userId={agent.id} /></RecordDetailPanel>
                  {isAdmin && <RecordDetailPanel value="merge-history" label="Merged duplicates" description="Immutable merge audit and original read-only CRM, Academy and Actions history."><AgentMergeHistory userId={agent.id} /></RecordDetailPanel>}
                </RecordDetailGroup>
              )}
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>

    {isSuperAdmin && <AgentMergeDialog
      open={mergeOpen && open}
      onOpenChange={setMergeOpen}
      sourceUserId={agent.id}
      sourceName={agent.name ?? "Unnamed agent"}
      onMerged={(primaryId) => {
        setMergeOpen(false);
        if (onMerged) onMerged(primaryId);
        else { onClose(); onRefresh(); }
      }}
    />}

    {/* Delete confirmation dialog */}
    <Dialog open={confirmDelete} onOpenChange={(v) => !v && setConfirmDelete(false)}>
      <DialogContent className="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-600">
            <Trash2 size={18} />
            Delete CRM Record
          </DialogTitle>
          <DialogDescription>
            This will permanently delete the CRM profile, supplier logins, status history, tags, and change requests for <strong>{agent.name}</strong>. This action cannot be undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmDelete(false)}>Cancel</Button>
          <Button
            className="bg-red-600 hover:bg-red-700 text-white"
            disabled={deleteRecord.isPending}
            onClick={() => deleteRecord.mutate({ userId: agent.id })}
          >
            {deleteRecord.isPending ? "Deleting..." : "Delete Permanently"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

// ─── Scrollable Tabs Bar ─────────────────────────────────────────────────────

function AgentRecordNavigation({ activeSection, onSelect }: { activeSection: CrmAgentRecordSection; onSelect: (section: CrmAgentRecordSection) => void }) {
  return (
    <nav aria-label="Agent record sections" className="grid gap-2 sm:grid-cols-2 lg:block lg:space-y-1 min-w-0 portal-form-grid">
      {CRM_AGENT_RECORD_SECTIONS.map((section) => {
        const Icon = section.icon;
        const active = section.id === activeSection;
        return (
          <button
            key={section.id}
            type="button"
            onClick={() => onSelect(section.id)}
            className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-3 text-left transition-colors ${active ? "border-[#00c9b4]/50 bg-[#D9EFEC]/15 text-foreground shadow-sm" : "border-transparent bg-muted/35 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground"}`}
            aria-current={active ? "page" : undefined}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${active ? "text-[#078f85]" : ""}`} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold leading-4">{section.label}</span>
              <span className="mt-1 block text-[11px] leading-4 opacity-80">{section.description}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function RecordDetailGroup({ title, description, defaultValue, children }: { title: string; description: string; defaultValue?: string[]; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border bg-card p-4 shadow-sm sm:p-5 portal-panel">
      <p className="text-xs font-semibold uppercase tracking-[.15em] text-[#25736F]">Agent record</p>
      <h2 className="mt-1 text-xl font-bold">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <Accordion type="multiple" defaultValue={defaultValue} className="mt-4 rounded-xl border bg-background px-4">
        {children}
      </Accordion>
    </section>
  );
}

function RecordDetailPanel({ value, label, description, children }: { value: string; label: string; description: string; children: React.ReactNode }) {
  return (
    <AccordionItem value={value}>
      <AccordionTrigger className="hover:no-underline">
        <span>
          <span className="block font-semibold">{label}</span>
          <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{description}</span>
        </span>
      </AccordionTrigger>
      <AccordionContent className="pt-2">{children}</AccordionContent>
    </AccordionItem>
  );
}

// ─── Profile Tab ────────────────────────────────────────────────────────────────────────────────

type SupplierLoginRow = { id: number; supplierName: string; notes?: string | null; username?: string | null };

function ProfileTab({ userId, profile, supplierLogins = [], onRefresh }: {
  userId: number;
  profile: CrmProfile | null;
  supplierLogins?: SupplierLoginRow[];
  onRefresh: () => void;
}) {
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    jltEmail: profile?.jltEmail ?? "",
    personalEmail: profile?.personalEmail ?? "",
    businessEmail: profile?.businessEmail ?? "",
    correspondenceEmailKind: profile?.correspondenceEmailKind ?? "",
    mobile: profile?.mobile ?? "",
    addressLine1: profile?.addressLine1 ?? "",
    addressLine2: profile?.addressLine2 ?? "",
    city: profile?.city ?? "",
    postcode: profile?.postcode ?? "",
    ukRegion: profile?.ukRegion ?? "",
    membershipTier: profile?.membershipTier ?? "",
    businessName: profile?.businessName ?? "",
    retailerCode: profile?.retailerCode ?? "",
    introducedBy: profile?.introducedBy ?? "",
    dateJoined: profile?.dateJoined ?? "",
    monthlySub: profile?.monthlySub ?? "",
    internalNotes: profile?.internalNotes ?? "",
    trainingStage: profile?.trainingStage ?? "",
  });

  // ── Status-change dialog state ──────────────────────────────────────────────
  const [statusDialog, setStatusDialog] = useState<null | "paused" | "in_notice" | "cancelled" | "suspended">(null);
  const [pauseEndsAt, setPauseEndsAt] = useState("");
  const [noticeEndsAt, setNoticeEndsAt] = useState("");
  const [cancelledAt, setCancelledAt] = useState("");
  const [statusNotes, setStatusNotes] = useState("");
  const [departureReasons, setDepartureReasons] = useState<DepartureReasonKey[]>([]);
  const [departureDetails, setDepartureDetails] = useState("");
  const [inContractChecked, setInContractChecked] = useState(false);
  const { items: CANCEL_CHECKLIST_ITEMS, supplierTasks: cancellationSupplierTasks } = getOffboardingChecklist(supplierLogins, []);
  const [cancelChecklist, setCancelChecklist] = useState<string[]>([]);

  const updateAgentStatus = trpc.crm.agentCrm.updateAgentStatus.useMutation({
    onSuccess: () => {
      toast.success("Agent status updated");
      setStatusDialog(null);
      setEditing(false);
      onRefresh();
      void utils.crm.agentCrm.getMembershipsOverview.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });

  function handleStatusChange(newStatus: string) {
    const prev = profile?.agentStatus ?? "active";
    if (newStatus === prev) return;
    if (newStatus === "paused") { setPauseEndsAt(""); setStatusNotes(""); setStatusDialog("paused"); return; }
    if (newStatus === "in_notice") { setNoticeEndsAt(""); setStatusNotes(""); setDepartureReasons([]); setDepartureDetails(""); setInContractChecked(!!profile?.inContract); setStatusDialog("in_notice"); return; }
    if (newStatus === "cancelled") { setCancelledAt(new Date().toISOString().split("T")[0]); setCancelChecklist([]); setStatusNotes(""); setStatusDialog("cancelled"); return; }
    if (newStatus === "suspended") { setStatusNotes(""); setStatusDialog("suspended"); return; }
    // active — no dialog needed, update directly
    updateAgentStatus.mutate({ userId, newStatus: newStatus as any });
  }

  function toggleDepartureReason(reason: DepartureReasonKey, checked: boolean) {
    setDepartureReasons((current) => checked
      ? [...current, reason]
      : current.filter((item) => item !== reason));
  }

  const updateProfile = trpc.crm.agentCrm.updateProfile.useMutation({
    onSuccess: () => { toast.success("Profile updated"); setEditing(false); onRefresh(); },
    onError: (e) => toast.error(e.message),
  });
  const assignId = trpc.crm.agentCrm.assignAgentId.useMutation({
    onSuccess: (data) => { toast.success("Agent ID assigned: " + data.uniqueAgentId); onRefresh(); },
    onError: (e) => toast.error(e.message),
  });

  // ── Supplier Directory Stage ────────────────────────────────────────────────
  const { data: stageData, refetch: refetchStage } = trpc.suppliers.getAgentStageFor.useQuery(
    { userId },
    { staleTime: 30000 }
  );
  const setSupplierStage = trpc.suppliers.setAgentStage.useMutation({
    onSuccess: () => { toast.success("Supplier directory stage updated"); refetchStage(); },
    onError: (e) => toast.error(e.message),
  });
  const currentStage = stageData?.stage ?? 1;

  function startEdit() {
    setForm({
      jltEmail: profile?.jltEmail ?? "",
      personalEmail: profile?.personalEmail ?? "",
      businessEmail: profile?.businessEmail ?? "",
      correspondenceEmailKind: profile?.correspondenceEmailKind ?? "",
      mobile: profile?.mobile ?? "",
      addressLine1: profile?.addressLine1 ?? "",
      addressLine2: profile?.addressLine2 ?? "",
      city: profile?.city ?? "",
      postcode: profile?.postcode ?? "",
      ukRegion: profile?.ukRegion ?? "",
      membershipTier: profile?.membershipTier ?? "",
      businessName: profile?.businessName ?? "",
      retailerCode: profile?.retailerCode ?? "",
      introducedBy: profile?.introducedBy ?? "",
      dateJoined: profile?.dateJoined ?? "",
      monthlySub: profile?.monthlySub ?? "",
      internalNotes: profile?.internalNotes ?? "",
      trainingStage: profile?.trainingStage ?? "",
    });
    setEditing(true);
  }

  const dialogs = (
    <>
      {/* ── Paused Dialog ── */}
      <Dialog open={statusDialog === "paused"} onOpenChange={(v) => !v && setStatusDialog(null)}>
        <DialogContent className="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">Paused</span>
              Set Pause End Date
            </DialogTitle>
            <DialogDescription>Enter the date when the agent's pause period ends. An email will be sent to memberships to pause their direct debit.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Pause Ends On <span className="text-destructive">*</span></Label>
              <Input type="date" value={pauseEndsAt} onChange={(e) => setPauseEndsAt(e.target.value)} min={new Date().toISOString().split("T")[0]} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Admin Notes (optional)</Label>
              <Textarea value={statusNotes} onChange={(e) => setStatusNotes(e.target.value)} rows={2} placeholder="Reason for pause..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialog(null)}>Cancel</Button>
            <Button
              disabled={!pauseEndsAt || updateAgentStatus.isPending}
              onClick={() => updateAgentStatus.mutate({ userId, newStatus: "paused", pauseEndsAt, notes: statusNotes || null })}
            >
              {updateAgentStatus.isPending ? "Saving..." : "Confirm Pause"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── In Notice Dialog ── */}
      <Dialog open={statusDialog === "in_notice"} onOpenChange={(v) => !v && setStatusDialog(null)}>
        <DialogContent className="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-800">In Notice</span>
              Set Final Date at JLT
            </DialogTitle>
            <DialogDescription>Enter the agent&apos;s final date and record why they are leaving. The reason is required for retention reporting; memberships will be emailed to cancel their direct debit at the end of the notice period.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Final Date at JLT <span className="text-destructive">*</span></Label>
              <Input type="date" value={noticeEndsAt} onChange={(e) => setNoticeEndsAt(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-2 block">Why is the agent leaving? <span className="text-destructive">*</span></Label>
              <p className="mb-2 text-xs text-muted-foreground">Select every reason that applies. These choices feed into Business Intelligence reporting.</p>
              <div className="grid gap-2 sm:grid-cols-2 min-w-0 portal-form-grid">
                {DEPARTURE_REASON_OPTIONS.map((reason) => (
                  <label key={reason.key} className="flex items-start gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs cursor-pointer hover:bg-muted/40">
                    <Checkbox
                      checked={departureReasons.includes(reason.key)}
                      onCheckedChange={(checked) => toggleDepartureReason(reason.key, checked === true)}
                      className="mt-0.5"
                    />
                    <span>{reason.label}</span>
                  </label>
                ))}
              </div>
              {departureReasons.length === 0 && <p className="mt-2 text-xs text-destructive">Select at least one reason to continue.</p>}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Departure details (optional)</Label>
              <Textarea value={departureDetails} onChange={(e) => setDepartureDetails(e.target.value)} rows={3} maxLength={3000} placeholder="Add helpful context, feedback or the agent's own words..." />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Admin Notes (optional)</Label>
              <Textarea value={statusNotes} onChange={(e) => setStatusNotes(e.target.value)} rows={2} placeholder="Reason for notice..." />
            </div>
            <label className="flex items-start gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-3 cursor-pointer">
              <Checkbox checked={inContractChecked} onCheckedChange={(checked) => setInContractChecked(checked === true)} className="mt-0.5" />
              <span>
                <span className="block text-sm font-semibold text-rose-900">Keep agent In Contract</span>
                <span className="block text-xs text-rose-700 mt-0.5">Use this when the agent remains active until their final client has returned. Commission Due and Commission Management will block commission processing until this status is removed.</span>
              </span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialog(null)}>Cancel</Button>
            <Button
              disabled={!noticeEndsAt || departureReasons.length === 0 || updateAgentStatus.isPending}
              onClick={() => updateAgentStatus.mutate({ userId, newStatus: "in_notice", noticeEndsAt, notes: statusNotes || null, departureReasons, departureDetails: departureDetails || null, inContract: inContractChecked })}
            >
              {updateAgentStatus.isPending ? "Saving..." : "Confirm In Notice"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Cancelled Dialog ── */}
      <Dialog open={statusDialog === "cancelled"} onOpenChange={(v) => !v && setStatusDialog(null)}>
        <DialogContent className="max-w-lg overflow-y-auto max-h-[calc(100dvh-2rem)] min-w-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">Cancelled</span>
              Confirm Cancellation
            </DialogTitle>
            <DialogDescription>Record the agent's final date and confirm which systems have been restricted. An email will be sent to memberships.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Final Date <span className="text-destructive">*</span></Label>
              <Input type="date" value={cancelledAt} onChange={(e) => setCancelledAt(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block font-medium">Systems to Restrict — tick all that apply</Label>
              <p className="text-xs text-muted-foreground mb-2">Each supplier confirmation covers every recorded login for that supplier. Unticked tasks remain in Memberships → Offboarding Required.</p>
              <div className="space-y-2 mt-1">
                {CANCEL_CHECKLIST_ITEMS.map((item) => (
                  <div key={item} className="flex items-center gap-2.5">
                    <Checkbox
                      id={`cancel-${item}`}
                      checked={cancelChecklist.includes(item)}
                      onCheckedChange={(checked) =>
                        setCancelChecklist(checked
                          ? [...cancelChecklist, item]
                          : cancelChecklist.filter((i) => i !== item)
                        )
                      }
                    />
                    <label htmlFor={`cancel-${item}`} className="text-sm cursor-pointer">
                      {item}
                      {cancellationSupplierTasks.find(task => task.key === item)?.loginIds.length! > 1 && (
                        <span className="ml-1 text-xs text-muted-foreground">(all {cancellationSupplierTasks.find(task => task.key === item)!.loginIds.length} recorded logins)</span>
                      )}
                    </label>
                  </div>
                ))}
              </div>
              {supplierLogins.length > 0 && (
                <div className="mt-3 p-3 bg-muted/40 rounded-lg">
                  <p className="text-xs font-medium text-muted-foreground mb-2">Active Supplier Logins to revoke:</p>
                  <div className="flex flex-wrap gap-1.5">
                    {supplierLogins.map((s) => (
                      <Badge key={s.id} variant="outline" className="text-xs">{s.supplierName}</Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Admin Notes (optional)</Label>
              <Textarea value={statusNotes} onChange={(e) => setStatusNotes(e.target.value)} rows={2} placeholder="Reason for cancellation..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialog(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={!cancelledAt || updateAgentStatus.isPending}
              onClick={() => updateAgentStatus.mutate({ userId, newStatus: "cancelled", cancelledAt, cancelChecklist, notes: statusNotes || null })}
            >
              {updateAgentStatus.isPending ? "Saving..." : "Confirm Cancellation"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Suspended Dialog ── */}
      <Dialog open={statusDialog === "suspended"} onOpenChange={(v) => !v && setStatusDialog(null)}>
        <DialogContent className="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800">Suspended</span>
              Suspend Agent Portal Access
            </DialogTitle>
            <DialogDescription>The agent's portal access will be immediately restricted. They will see a message advising them to contact memberships@thejltgroup.co.uk.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="p-3 bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-800 rounded-lg">
              <p className="text-sm text-purple-800 dark:text-purple-300 font-medium">Portal access will be blocked immediately upon confirmation.</p>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Admin Notes (optional)</Label>
              <Textarea value={statusNotes} onChange={(e) => setStatusNotes(e.target.value)} rows={2} placeholder="Reason for suspension..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setStatusDialog(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={updateAgentStatus.isPending}
              onClick={() => updateAgentStatus.mutate({ userId, newStatus: "suspended", notes: statusNotes || null })}
            >
              {updateAgentStatus.isPending ? "Saving..." : "Confirm Suspension"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  if (!editing) {
    return (
      <>
        <div className="space-y-6">
          {/* Actions */}
          <div className="flex gap-2 justify-end portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            {!profile?.uniqueAgentId && (
              <Button size="sm" variant="outline" onClick={() => assignId.mutate({ userId })} disabled={assignId.isPending}>
                <BadgeCheck className="h-3.5 w-3.5 mr-1.5" />Assign Agent ID
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={startEdit}>
              <Pencil className="h-3.5 w-3.5 mr-1.5" />Edit Profile
            </Button>
          </div>

          {/* Status & Membership */}
          <Section title="Status & Membership">
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
              <Field label="Agent Status">
                <StatusBadge status={profile?.agentStatus} />
              </Field>
              {profile?.agentStatus === "in_notice" && (
                <Field label="Commission Hold">
                  <div className="flex flex-wrap items-center gap-2 portal-filters">
                    <Badge variant="outline" className={profile.inContract ? "border-rose-500 bg-rose-50 text-rose-700" : "border-muted-foreground/30 text-muted-foreground"}>
                      {profile.inContract ? "In Contract — commission held" : "Not In Contract"}
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className={profile.inContract ? "border-rose-300 text-rose-700 hover:bg-rose-50" : "border-rose-300 text-rose-700 hover:bg-rose-50"}
                      disabled={updateProfile.isPending}
                      onClick={() => updateProfile.mutate({ userId, inContract: !profile.inContract })}
                    >
                      {updateProfile.isPending ? "Saving..." : profile.inContract ? "Remove In Contract hold" : "Mark In Contract"}
                    </Button>
                    <p className="w-full text-xs text-muted-foreground">
                      Only remove this after the agent’s final client has returned from travel. While active, related commission records cannot be processed or paid.
                    </p>
                  </div>
                </Field>
              )}
              <Field label="Membership Tier">
                {profile?.membershipTier
                  ? <Badge variant="secondary">{profile.membershipTier}</Badge>
                  : <span className="text-muted-foreground text-sm">Not set</span>}
              </Field>
              <Field label="Monthly Subscription" value={profile?.monthlySub} />
              <Field label="Training Stage">
                {profile?.trainingStage
                  ? <Badge variant="outline" className="text-xs">{profile.trainingStage}</Badge>
                  : <span className="text-muted-foreground text-sm">Not set</span>}
              </Field>
              <Field label="Supplier Directory Stage">
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className={`text-xs ${
                      currentStage === 3 ? "border-green-500 text-green-700 bg-green-50" :
                      currentStage === 2 ? "border-blue-500 text-blue-700 bg-blue-50" :
                      "border-amber-500 text-amber-700 bg-amber-50"
                    }`}
                  >
                    Stage {currentStage} — {currentStage === 1 ? "Training Only" : currentStage === 2 ? "Select Credentials" : "Full Access"}
                  </Badge>
                  <div className="flex gap-1">
                    {[1, 2, 3].map((s) => (
                      <button
                        key={s}
                        onClick={() => setSupplierStage.mutate({ userId, stage: s })}
                        disabled={s === currentStage || setSupplierStage.isPending}
                        className={`w-7 h-7 rounded text-xs font-semibold transition-colors ${
                          s === currentStage
                            ? "bg-primary text-primary-foreground cursor-default"
                            : "bg-muted hover:bg-muted/80 text-muted-foreground hover:text-foreground"
                        }`}
                        title={`Set Stage ${s}`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              </Field>
              <Field label="Date Joined" value={profile?.dateJoined} />
            </div>
          </Section>

          {/* Contact Details */}
          <Section title="Contact Details">
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
              <Field label="JLT Email" value={profile?.jltEmail} icon={<Mail className="h-3.5 w-3.5" />} />
              <Field label="Personal Email" value={profile?.personalEmail} icon={<Mail className="h-3.5 w-3.5" />} />
              <Field label="Business Email" value={profile?.businessEmail} icon={<Mail className="h-3.5 w-3.5" />} />
              <Field label="Portal correspondence">
                {profile?.correspondenceEmailKind ? (
                  <Badge variant="secondary" className="capitalize">{profile.correspondenceEmailKind} email</Badge>
                ) : (
                  <span className="text-sm text-muted-foreground">Login email (default)</span>
                )}
              </Field>
              <Field label="Mobile" value={profile?.mobile} icon={<Phone className="h-3.5 w-3.5" />} />
              <Field label="UK Region" value={profile?.ukRegion} icon={<MapPin className="h-3.5 w-3.5" />} />
            </div>
            {(profile?.addressLine1 || profile?.city) && (
              <div className="mt-3 bg-muted/40 rounded-lg p-3 text-sm">
                <p className="text-xs font-medium text-muted-foreground mb-1 uppercase tracking-wide">Address</p>
                {profile?.addressLine1 && <p>{profile.addressLine1}</p>}
                {profile?.addressLine2 && <p>{profile.addressLine2}</p>}
                {(profile?.city || profile?.postcode) && <p>{[profile?.city, profile?.postcode].filter(Boolean).join(", ")}</p>}
              </div>
            )}
          </Section>

          {/* Emergency Contact */}
          {(profile?.emergencyContactName || profile?.emergencyContactPhone) && (
            <Section title="Emergency Contact">
              <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
                <Field label="Name" value={profile?.emergencyContactName} icon={<User className="h-3.5 w-3.5" />} />
                <Field label="Phone" value={profile?.emergencyContactPhone} icon={<Phone className="h-3.5 w-3.5" />} />
              </div>
            </Section>
          )}

          {/* Business Details */}
          <Section title="Business Details">
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
              <Field label="Business Name" value={profile?.businessName} icon={<Building2 className="h-3.5 w-3.5" />} />
              <Field label="Retailer Code" value={profile?.retailerCode} />
              <Field label="Introduced By" value={profile?.introducedBy} icon={<User className="h-3.5 w-3.5" />} />
            </div>
          </Section>

          {/* Internal Notes */}
          {profile?.internalNotes && (
            <Section title="Internal Notes">
              <p className="text-sm whitespace-pre-wrap text-foreground/80">{profile.internalNotes}</p>
            </Section>
          )}

          {!profile && (
            <div className="text-center py-10 text-muted-foreground border-2 border-dashed rounded-xl">
              <UserCheck className="h-10 w-10 mx-auto mb-2 opacity-20" />
              <p className="text-sm font-medium">No CRM profile yet</p>
              <p className="text-xs mt-1">Click Edit Profile to add details</p>
            </div>
          )}
        </div>
        {dialogs}
      </>
    );
  }

  // Edit mode
  return (
    <>
      <div className="space-y-6">
        {/* Status & Membership */}
        <Section title="Status & Membership">
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Agent Status</Label>
              <Select value={profile?.agentStatus ?? "active"} onValueChange={handleStatusChange} disabled={updateAgentStatus.isPending || updateProfile.isPending}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {AGENT_STATUS_OPTIONS.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-xs text-muted-foreground">Status changes are saved separately from profile details.</p>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Membership Tier</Label>
              <Select value={form.membershipTier || "_none"} onValueChange={(v) => setForm({ ...form, membershipTier: v === "_none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select tier" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">— Not set —</SelectItem>
                  {MEMBERSHIP_TIERS.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Monthly Subscription</Label>
              <Input value={form.monthlySub} onChange={(e) => setForm({ ...form, monthlySub: e.target.value })} placeholder="e.g. £87" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Training Stage</Label>
              <Select value={form.trainingStage || "_none"} onValueChange={(v) => setForm({ ...form, trainingStage: v === "_none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select stage" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">— Not set —</SelectItem>
                  <SelectItem value="Training">Training</SelectItem>
                  <SelectItem value="Agent Accelerator">Agent Accelerator</SelectItem>
                  <SelectItem value="Accredited">Accredited</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Date Joined</Label>
              <Input type="date" value={form.dateJoined} onChange={(e) => setForm({ ...form, dateJoined: e.target.value })} />
            </div>
          </div>
        </Section>

        {/* Contact Details */}
        <Section title="Contact Details">
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">JLT Email</Label>
              <Input value={form.jltEmail} onChange={(e) => setForm({ ...form, jltEmail: e.target.value })} placeholder="agent@thejltgroup.co.uk" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Personal Email</Label>
              <Input value={form.personalEmail} onChange={(e) => setForm({ ...form, personalEmail: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Business Email</Label>
              <Input value={form.businessEmail} onChange={(e) => setForm({ ...form, businessEmail: e.target.value })} />
            </div>
            <div className="col-span-2 rounded-lg border border-primary/20 bg-primary/5 p-3">
              <Label className="text-xs font-semibold text-foreground mb-1.5 block">Portal correspondence email</Label>
              <p className="mb-2 text-xs text-muted-foreground">Choose which saved CRM address receives Portal correspondence, including operational, Academy, membership and campaign emails. The agent continues to sign in and reset their password with their original Portal login email.</p>
              <Select value={form.correspondenceEmailKind || "login"} onValueChange={(v) => setForm({ ...form, correspondenceEmailKind: v === "login" ? "" : v as "jlt" | "personal" | "business" })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="login">Login email (default until chosen)</SelectItem>
                  <SelectItem value="jlt">Use JLT email{form.jltEmail ? ` — ${form.jltEmail}` : ""}</SelectItem>
                  <SelectItem value="personal">Use personal email{form.personalEmail ? ` — ${form.personalEmail}` : ""}</SelectItem>
                  <SelectItem value="business">Use business email{form.businessEmail ? ` — ${form.businessEmail}` : ""}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Mobile</Label>
              <Input value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">UK Region</Label>
              <Select value={form.ukRegion || "_none"} onValueChange={(v) => setForm({ ...form, ukRegion: v === "_none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select region" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">— Not set —</SelectItem>
                  {UK_REGIONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-4 mt-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div className="col-span-2">
              <Label className="text-xs text-muted-foreground mb-1.5 block">Address Line 1</Label>
              <Input value={form.addressLine1} onChange={(e) => setForm({ ...form, addressLine1: e.target.value })} />
            </div>
            <div className="col-span-2">
              <Label className="text-xs text-muted-foreground mb-1.5 block">Address Line 2</Label>
              <Input value={form.addressLine2} onChange={(e) => setForm({ ...form, addressLine2: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">City</Label>
              <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Postcode</Label>
              <Input value={form.postcode} onChange={(e) => setForm({ ...form, postcode: e.target.value })} />
            </div>
          </div>
        </Section>

        {/* Business Details */}
        <Section title="Business Details">
          <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Business Name</Label>
              <Input value={form.businessName} onChange={(e) => setForm({ ...form, businessName: e.target.value })} placeholder="Trading name" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Retailer Code</Label>
              <Input value={form.retailerCode} onChange={(e) => setForm({ ...form, retailerCode: e.target.value })} placeholder="e.g. TRAAV" />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground mb-1.5 block">Introduced By</Label>
              <Input value={form.introducedBy} onChange={(e) => setForm({ ...form, introducedBy: e.target.value })} placeholder="Referral source" />
            </div>
          </div>
        </Section>

        {/* Internal Notes */}
        <Section title="Internal Notes">
          <Textarea
            value={form.internalNotes}
            onChange={(e) => setForm({ ...form, internalNotes: e.target.value })}
            rows={4}
            placeholder="Internal notes visible to admin only..."
          />
        </Section>

        <div className="flex gap-2 justify-end pt-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <Button variant="outline" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
          <Button size="sm" onClick={() => updateProfile.mutate({
            userId,
            jltEmail: form.jltEmail || null,
            personalEmail: form.personalEmail || null,
            businessEmail: form.businessEmail || null,
            correspondenceEmailKind: (form.correspondenceEmailKind || null) as "jlt" | "personal" | "business" | null,
            mobile: form.mobile || null,
            addressLine1: form.addressLine1 || null,
            addressLine2: form.addressLine2 || null,
            city: form.city || null,
            postcode: form.postcode || null,
            ukRegion: form.ukRegion || null,
            membershipTier: form.membershipTier || null,
            businessName: form.businessName || null,
            retailerCode: form.retailerCode || null,
            introducedBy: form.introducedBy || null,
            dateJoined: form.dateJoined || null,
            monthlySub: form.monthlySub || null,
            internalNotes: form.internalNotes || null,
            trainingStage: form.trainingStage || null,
          })} disabled={updateProfile.isPending || updateAgentStatus.isPending || statusDialog !== null}>
            {updateProfile.isPending ? "Saving..." : "Save Changes"}
          </Button>
        </div>
      </div>
      {dialogs}
    </>
  );
}

// ─── Recent Email Tab ─────────────────────────────────────────────────────────

function formatAgentEmailTimestamp(value: Date | string) {
  return new Date(value).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getAgentEmailType(triggerKey: string | null) {
  if (!triggerKey) return "Portal email";
  if (triggerKey.startsWith("campaign")) return "Campaign";
  if (triggerKey.startsWith("gc_receipt")) return "Membership receipt";
  if (triggerKey.startsWith("resend")) return "Resent email";

  const labels: Record<string, string> = {
    gc_payment_failed: "Payment failed",
    payment_received: "Client payment",
    direct: "Direct message",
    credentials: "Login credentials",
    password_reset: "Password reset",
    nudge: "Sign-up nudge",
    weekly_digest: "Weekly digest",
    event_reminder: "Event reminder",
    confirmation_reminder: "Confirmation reminder",
  };
  return labels[triggerKey] ?? triggerKey.replace(/[_-]+/g, " ");
}

function AgentEmailsTab({ userId }: { userId: number }) {
  const [previewId, setPreviewId] = useState<number | null>(null);
  const { data, isLoading, isError, isFetching, refetch } = trpc.crm.agentEmailLog.list.useQuery(
    { userId, limit: 12, offset: 0 },
    { staleTime: 30_000 },
  );
  const { data: previewData } = trpc.crm.agentEmailLog.getBody.useQuery(
    { id: previewId! },
    { enabled: previewId !== null },
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 rounded-xl border border-[#D9EFEC]/40 bg-[#D9EFEC]/10 px-4 py-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
        <div className="flex min-w-0 gap-3">
          <div className="mt-0.5 rounded-lg bg-[#25736F]/15 p-2 text-[#25736F]">
            <Mail className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold">Latest portal emails</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">The 12 most recent emails logged as sent to this agent, shown in UK time.</p>
          </div>
        </div>
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => void refetch()} disabled={isFetching}>
          {isFetching ? "Refreshing..." : "Refresh"}
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4].map((index) => <div key={index} className="h-20 animate-pulse rounded-xl bg-muted" />)}
        </div>
      ) : isError ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-8 text-center">
          <p className="text-sm font-medium">Recent emails could not be loaded.</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => void refetch()}>Retry</Button>
        </div>
      ) : !data?.rows.length ? (
        <div className="rounded-xl border-2 border-dashed py-10 text-center text-muted-foreground">
          <Mail className="mx-auto mb-2 h-9 w-9 opacity-25" />
          <p className="text-sm font-medium">No portal emails recorded for this agent yet</p>
          <p className="mt-1 text-xs">Future Portal emails will appear here automatically.</p>
        </div>
      ) : (
        <div className="divide-y overflow-hidden rounded-xl border bg-card portal-panel">
          {data.rows.map((email) => (
            <div key={email.id} className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/25">
              <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${email.status === "sent" ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-700"}`}>
                <Mail className="h-3.5 w-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={email.subject}>{email.subject}</p>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span>{getAgentEmailType(email.triggerKey)}</span>
                  <span aria-hidden="true">•</span>
                  <span>{formatAgentEmailTimestamp(email.sentAt)}</span>
                  <span className={email.status === "sent" ? "text-emerald-700" : "text-rose-700"}>{email.status === "sent" ? "Sent" : email.status ?? "Unknown"}</span>
                </div>
              </div>
              <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setPreviewId(email.id)}>
                <Eye className="mr-1.5 h-3.5 w-3.5" />View
              </Button>
            </div>
          ))}
        </div>
      )}

      <Dialog open={previewId !== null} onOpenChange={(open) => !open && setPreviewId(null)}>
        <DialogContent className="max-w-3xl overflow-y-auto max-h-[calc(100dvh-2rem)] min-w-0">
          <DialogHeader>
            <DialogTitle className="text-base">{previewData?.subject ?? "Email preview"}</DialogTitle>
            {previewData && (
              <DialogDescription>
                Sent to {previewData.toName ? `${previewData.toName} <${previewData.toEmail}>` : previewData.toEmail}
                {" · "}{formatAgentEmailTimestamp(previewData.sentAt)}
              </DialogDescription>
            )}
          </DialogHeader>
          {previewData?.bodyHtml ? (
            <div className="mt-2 overflow-hidden rounded-lg border" style={{ minHeight: 300 }}>
              <iframe
                srcDoc={previewData.bodyHtml}
                title="Email preview"
                className="w-full"
                style={{ height: 500, border: "none" }}
                sandbox="allow-same-origin"
              />
            </div>
          ) : (
            <div className="p-8 text-center text-sm text-muted-foreground">No preview is available for this email.</div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}


// ─── Supplier Access Tab ──────────────────────────────────────────────────────

// ─── Bank Details Tab ─────────────────────────────────────────────────────────

function BankDetailsTab({ userId, profile, onRefresh }: { userId: number; profile: CrmProfile | null; onRefresh: () => void; }) {
  const [editing, setEditing] = useState(false);
  const [showSort, setShowSort] = useState(false);
  const [showAcc, setShowAcc] = useState(false);
  const [form, setForm] = useState({ bankAccountName: "", bankSortCode: "", bankAccountNumber: "" });

  const updateProfile = trpc.crm.agentCrm.updateProfile.useMutation({
    onSuccess: () => { toast.success("Bank details saved"); setEditing(false); onRefresh(); },
    onError: (e) => toast.error(e.message),
  });

  function startEdit() {
    setForm({ bankAccountName: profile?.bankAccountName ?? "", bankSortCode: "", bankAccountNumber: "" });
    setEditing(true);
  }

  if (!editing) {
    const hasBankDetails = profile?.bankAccountName || profile?.bankSortCode || profile?.bankAccountNumber;
    return (
      <div className="space-y-5">
        {hasBankDetails ? (
          <Section title="Bank Account">
            <div className="space-y-3">
              <Field label="Account Name" value={profile?.bankAccountName} />
              {profile?.bankSortCode && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Sort Code</p>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-mono">{showSort ? profile.bankSortCode : "••-••-••"}</span>
                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => setShowSort(!showSort)}>
                      {showSort ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </Button>
                  </div>
                </div>
              )}
              {profile?.bankAccountNumber && (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Account Number</p>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-mono">{showAcc ? profile.bankAccountNumber : "••••••••"}</span>
                    <Button size="sm" variant="ghost" className="h-6 w-6 p-0" onClick={() => setShowAcc(!showAcc)}>
                      {showAcc ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </Section>
        ) : (
          <div className="text-center py-10 text-muted-foreground border-2 border-dashed rounded-xl">
            <Banknote className="h-10 w-10 mx-auto mb-2 opacity-20" />
            <p className="text-sm font-medium">No bank details on file</p>
          </div>
        )}
        <Button size="sm" variant="outline" onClick={startEdit}>
          <Pencil className="h-3.5 w-3.5 mr-1.5" />Update Bank Details
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm text-amber-800 dark:text-amber-400">
        Bank details are encrypted at rest. Leave sort code / account number blank to keep existing values.
      </div>
      <div className="space-y-3">
        <div>
          <Label className="text-xs text-muted-foreground mb-1.5 block">Account Name</Label>
          <Input value={form.bankAccountName} onChange={(e) => setForm({ ...form, bankAccountName: e.target.value })} />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground mb-1.5 block">Sort Code</Label>
          <Input value={form.bankSortCode} onChange={(e) => setForm({ ...form, bankSortCode: e.target.value })} placeholder="Leave blank to keep existing" />
        </div>
        <div>
          <Label className="text-xs text-muted-foreground mb-1.5 block">Account Number</Label>
          <Input value={form.bankAccountNumber} onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })} placeholder="Leave blank to keep existing" />
        </div>
      </div>
      <div className="flex gap-2 justify-end portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
        <Button variant="outline" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
        <Button size="sm" onClick={() => updateProfile.mutate({
          userId,
          bankAccountName: form.bankAccountName || null,
          ...(form.bankSortCode ? { bankSortCode: form.bankSortCode } : {}),
          ...(form.bankAccountNumber ? { bankAccountNumber: form.bankAccountNumber } : {}),
        })} disabled={updateProfile.isPending}>
          {updateProfile.isPending ? "Saving..." : "Save"}
        </Button>
      </div>
    </div>
  );
}

// ─── Docs Tab ─────────────────────────────────────────────────────────────────

type ContractData = { signatureDataUrl?: string | null; signerName?: string | null; signerAddress?: string | null; contractSignedAt?: Date | null; } | null;

type TermsRecord = { termsVersionId?: number; id: number; versionLabel: string; signedName: string | null; signedAt: Date | null; ipAddress: string | null; userAgent: string | null; signatureImage: string | null; description: string | null; };

function TermsCertificateModal({ record, agentEmail, agentUserId, onClose }: { record: TermsRecord; agentEmail: string | null; agentUserId: number; onClose: () => void; }) {
  const certRef = useRef<HTMLDivElement>(null);
  const refNumber = `JLT-SIGN-${record.id.toString().padStart(6, "0")}`;
  const { format } = { format: (d: Date, fmt: string) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
    return fmt
      .replace("d MMMM yyyy 'at' HH:mm:ss 'UTC'", `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`)
      .replace("d MMMM yyyy 'at' HH:mm 'UTC'", `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`);
  }};
  const handlePrint = () => {
    const content = certRef.current?.innerHTML;
    if (!content) return;
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(`<!DOCTYPE html><html><head><title>Signing Certificate — ${record.signedName}</title><style>body{font-family:'Times New Roman',serif;margin:40px;color:#000}.cert-header{text-align:center;border-bottom:2px solid #000;padding-bottom:20px;margin-bottom:24px}.cert-header h1{font-size:22px;font-weight:bold;margin:0 0 4px}.cert-ref{background:#f5f5f5;border:1px solid #ddd;padding:10px 16px;font-family:monospace;font-size:13px;margin:16px 0}.cert-statement{background:#f9f9f9;border-left:4px solid #000;padding:12px 16px;margin:20px 0;font-style:italic}.cert-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:20px 0}.cert-field label{font-weight:bold;display:block;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#555}.cert-field span{font-size:14px}.cert-footer{margin-top:32px;border-top:1px solid #ccc;padding-top:16px;font-size:11px;color:#666}</style></head><body>${content}</body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl overflow-y-auto max-h-[calc(100dvh-2rem)] min-w-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ScrollText className="h-5 w-5" />Legacy Signing Certificate</DialogTitle>
        </DialogHeader>
        <div ref={certRef} className="font-serif text-sm text-foreground">
          <div className="text-center border-b-2 border-foreground pb-5 mb-6">
            <h1 className="text-xl font-bold tracking-tight">ELECTRONIC SIGNING CERTIFICATE</h1>
            <p className="text-muted-foreground text-xs mt-1">JLT Group — Agent Agreement &amp; Terms and Conditions</p>
          </div>
          <div className="bg-muted border rounded px-4 py-2 font-mono text-sm mb-5">Reference: <strong>{refNumber}</strong></div>
          <div className="border-l-4 border-foreground pl-4 py-2 bg-muted/30 italic text-sm mb-5">
            This legacy certificate displays the acceptance details held in the portal. It is not a saved signed agreement PDF or the separate factual certificate created for new frozen PDFs.
          </div>
          <div className="grid gap-x-6 gap-y-4 mb-5 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">Full Name (as signed)</label><span className="text-base font-medium">{record.signedName}</span></div>
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">Account Email</label><span className="text-base">{agentEmail}</span></div>
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">Terms Version</label><span className="text-base font-medium">{record.versionLabel}</span></div>
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">Date &amp; Time of Signing</label><span className="text-base">{record.signedAt ? format(new Date(record.signedAt), "d MMMM yyyy 'at' HH:mm:ss 'UTC'") : "—"}</span></div>
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">IP Address</label><span className="text-base font-mono">{record.ipAddress ?? "Not recorded"}</span></div>
            <div><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">User ID</label><span className="text-base font-mono">#{agentUserId}</span></div>
          </div>
          {record.userAgent && <div className="mb-5"><label className="text-xs uppercase tracking-wider font-semibold text-muted-foreground block mb-0.5">Browser / Device</label><span className="text-xs font-mono text-muted-foreground break-all">{record.userAgent}</span></div>}
          <div className="border-t pt-4 mt-4 text-xs text-muted-foreground">
            <p>This legacy certificate was generated from the portal signing record. No historical signed PDF has been recreated. This is a factual record, not a legal-validity assurance.</p>
            <p className="mt-2"><strong>Issued by:</strong> Janine Loves Ltd t/a JLT Group (Company No. 12178075) &nbsp;·&nbsp; <strong>Certificate generated:</strong> {format(new Date(), "d MMMM yyyy 'at' HH:mm 'UTC'")}</p>
          </div>
        </div>
        <DialogFooter className="flex gap-2 mt-4">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={handlePrint} className="gap-2"><Printer className="h-4 w-4" />Print / Save as PDF</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DocsTab({ userId, profile, contractData, onRefresh }: { userId: number; profile: CrmProfile | null; contractData: ContractData; onRefresh: () => void; }) {
  const actor = useAgreementActor();
  const evidence = useAgreementEvidence(userId, actor.fullAdmin, actor.key);
  const idRef = useRef<HTMLInputElement>(null);
  const poaRef = useRef<HTMLInputElement>(null);
  const [showSignature, setShowSignature] = useState(false);
  const [showTermsSig, setShowTermsSig] = useState<Record<number, boolean>>({});
  const [selectedTermsRecord, setSelectedTermsRecord] = useState<TermsRecord | null>(null);
  const utils = trpc.useUtils();
  const { data: termsHistory, isLoading: termsLoading, error: termsError } = useOwnedCallQuery(`${actor.key}:${userId}`, () => utils.client.terms.getAgentSigningHistory.query({ userId }), actor.fullAdmin);
  const owner = `${actor.key}:${userId}`;
  const currentOwner = useRef(owner); currentOwner.current = owner;
  const mounted = useRef(true);
  const fileSequence = useRef({ id: 0, proof_of_address: 0 });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setShowSignature(false); setShowTermsSig({}); setSelectedTermsRecord(null); fileSequence.current.id++; fileSequence.current.proof_of_address++; }, [owner]);
  const uploadDoc = trpc.crm.agentCrm.uploadIdDoc.useMutation({
    onSuccess: (_data, variables) => { if (mounted.current && variables.userId === userId && currentOwner.current === owner) { toast.success("Document uploaded"); onRefresh(); } },
    onError: (e, variables) => { if (mounted.current && variables.userId === userId && currentOwner.current === owner) toast.error(e.message); },
  });

  async function handleUpload(type: "id" | "proof_of_address", file: File) {
    if (!actor.fullAdmin || uploadDoc.isPending) return;
    const submittedOwner = owner;
    const sequence = ++fileSequence.current[type];
    const reader = new FileReader();
    reader.onload = () => {
      if (!mounted.current || currentOwner.current !== submittedOwner || sequence !== fileSequence.current[type]) return;
      const base64 = (reader.result as string).split(",")[1];
      uploadDoc.mutate({ userId, docType: type, fileBase64: base64, fileName: file.name, mimeType: file.type });
    };
    reader.readAsDataURL(file);
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-label="Saved contract PDFs">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Saved signed contracts</h3>
        <AgreementEvidenceList {...evidence} items={evidence.items.filter(item => item.source !== "terms")} />
      </section>
      {/* Contract documents section */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Signed Contract</h3>
        {contractData ? (
          <div className="rounded-lg border p-4 space-y-3">
            <div className="flex items-start justify-between gap-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <div className="min-w-0">
                <p className="text-sm font-medium">Membership Contract</p>
                {contractData.contractSignedAt && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Signed {new Date(contractData.contractSignedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}
                    {contractData.signerName ? ` by ${contractData.signerName}` : ""}
                  </p>
                )}
                {contractData.signerAddress && (
                  <p className="text-xs text-muted-foreground mt-0.5">{contractData.signerAddress}</p>
                )}
              </div>
              {contractData.signatureDataUrl && (
                <Button size="sm" variant="outline" onClick={() => setShowSignature(!showSignature)} className="shrink-0">
                  <Eye className="h-3.5 w-3.5 mr-1.5" />{showSignature ? "Hide" : "View"} Signature
                </Button>
              )}
            </div>
            {showSignature && contractData.signatureDataUrl && (
              <div className="border rounded-md p-3 bg-white">
                <p className="text-xs text-muted-foreground mb-2">Drawn signature:</p>
                <img
                  src={contractData.signatureDataUrl}
                  alt="Contract signature"
                  className="max-h-24 border rounded"
                  style={{ background: "white" }}
                />
              </div>
            )}
            {/* Legal evidence link */}
            <div className="pt-1 border-t">
              <Link href={`/crm/agents/${userId}/contract-evidence`}>
                <Button size="sm" variant="outline" className="w-full gap-2 text-primary border-primary/30 hover:bg-primary/5">
                  <Shield className="h-3.5 w-3.5" />
                  View Full Legal Evidence Record
                  <ExternalLink className="h-3 w-3 ml-auto" />
                </Button>
              </Link>
              <p className="text-xs text-muted-foreground mt-1.5 text-center">
                Full audit trail: IP address, browser, consent confirmation, contract snapshot &amp; integrity hash
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-4 text-center">
            <FileText className="h-6 w-6 mx-auto mb-1.5 text-muted-foreground opacity-40" />
            <p className="text-sm text-muted-foreground">No signed contract found</p>
            <p className="text-xs text-muted-foreground mt-0.5">Agent may have joined before the self-sign-up flow was introduced.</p>
          </div>
        )}
      </div>

      <Separator />

      {/* Identity documents section */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Identity Documents</h3>
        <DocUploadRow
          label="ID Document"
          description="Passport, driving licence, or national ID"
          url={resolveDocUrl(profile?.idDocUrl)}
          inputRef={idRef}
          onUpload={(f) => handleUpload("id", f)}
          loading={uploadDoc.isPending}
        />
        <Separator />
        <DocUploadRow
          label="Proof of Address"
          description="Utility bill or bank statement (within 3 months)"
          url={resolveDocUrl(profile?.proofOfAddressUrl)}
          inputRef={poaRef}
          onUpload={(f) => handleUpload("proof_of_address", f)}
          loading={uploadDoc.isPending}
        />
      </div>

      <Separator />

      {/* Terms signing history */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Terms &amp; Conditions Signings</h3>
        {termsLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : termsError ? <p role="alert" className="text-sm text-muted-foreground">Signing history could not be loaded. This does not mean there is no signed record.</p> : !termsHistory?.length ? (
          <div className="rounded-lg border border-dashed p-4 text-center">
            <FileSignature className="h-6 w-6 mx-auto mb-1.5 text-muted-foreground opacity-40" />
            <p className="text-sm text-muted-foreground">No terms signed yet</p>
          </div>
        ) : (
          <div className="space-y-3">
            {termsHistory.map((record) => (
              <div key={record.id} className="rounded-lg border p-4 space-y-3">
                <div className="flex items-start justify-between gap-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{record.versionLabel}</p>
                    {record.signedAt && (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Signed {new Date(record.signedAt).toLocaleString("en-GB", {
                          day: "numeric", month: "long", year: "numeric",
                          hour: "2-digit", minute: "2-digit",
                        })}
                        {record.signedName ? ` by ${record.signedName}` : ""}
                      </p>
                    )}
                    {record.ipAddress && (
                      <p className="text-xs text-muted-foreground mt-0.5">IP: {record.ipAddress}</p>
                    )}
                  </div>
                  <div className="flex gap-2 shrink-0">
                    {record.signatureImage && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setShowTermsSig(prev => ({ ...prev, [record.id]: !prev[record.id] }))}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1.5" />
                        {showTermsSig[record.id] ? "Hide" : "View"} Signature
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1"
                      onClick={() => setSelectedTermsRecord(record as TermsRecord)}
                    >
                      <ScrollText className="h-3.5 w-3.5" />
                      Legacy certificate
                    </Button>
                  </div>
                </div>
                {evidence.items.filter(item => item.source === "terms" && item.sourceId === (record as TermsRecord).termsVersionId).map(item => <AgreementEvidenceLinks key={item.id} item={item} />)}
                {!evidence.loading && !evidence.error && ((record as TermsRecord).termsVersionId != null || !evidence.items.some(item => item.source === "terms")) && !evidence.items.some(item => item.source === "terms" && item.sourceId === (record as TermsRecord).termsVersionId) && <p className="text-xs text-muted-foreground">No saved signed PDF is available for this older signing record.</p>}
                {showTermsSig[record.id] && record.signatureImage && (
                  <div className="border rounded-md p-3 bg-white">
                    <p className="text-xs text-muted-foreground mb-2">Drawn signature:</p>
                    <img
                      src={record.signatureImage}
                      alt="Terms signature"
                      className="max-h-24 border rounded"
                      style={{ background: "white" }}
                    />
                  </div>
                )}
                {record.userAgent && (
                  <p className="text-xs text-muted-foreground border-t pt-2 truncate">
                    Browser: {record.userAgent}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {evidence.error && <p role="alert" className="text-sm text-muted-foreground">{evidence.error}</p>}
      {evidence.items.filter(item => item.source === "terms" && !termsHistory?.some(record => (record as TermsRecord).termsVersionId === item.sourceId)).length > 0 && <AgreementEvidenceList items={evidence.items.filter(item => item.source === "terms" && !termsHistory?.some(record => (record as TermsRecord).termsVersionId === item.sourceId))} loading={false} />}
      {/* Terms Certificate Modal */}
      {selectedTermsRecord && (
        <TermsCertificateModal
          record={selectedTermsRecord}
          agentEmail={profile?.jltEmail ?? profile?.personalEmail ?? profile?.businessEmail ?? null}
          agentUserId={userId}
          onClose={() => setSelectedTermsRecord(null)}
        />
      )}
    </div>
  );
}

function DocUploadRow({ label, description, url, inputRef, onUpload, loading }: {
  label: string; description: string; url?: string | null;
  inputRef: React.RefObject<HTMLInputElement | null>; onUpload: (f: File) => void; loading: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground mt-0.5">{description}</p>
        {url && (
          <a href={url} target="_blank" rel="noopener noreferrer" className="text-xs text-primary underline mt-1 inline-block">
            View uploaded document
          </a>
        )}
      </div>
      <div className="shrink-0">
        <input ref={inputRef} type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => { if (e.target.files?.[0]) onUpload(e.target.files[0]); }} />
        <Button size="sm" variant="outline" onClick={() => inputRef.current?.click()} disabled={loading}>
          <Upload className="h-3.5 w-3.5 mr-1.5" />{url ? "Replace" : "Upload"}
        </Button>
      </div>
    </div>
  );
}

// ─── Tags Tab ─────────────────────────────────────────────────────────────────

export function TagsTab({ userId, tags, canWrite = false, onRefresh }: { userId: number; tags: readonly string[]; canWrite?: boolean; onRefresh: () => void; }) {
  const [customTag, setCustomTag] = useState("");
  const addTag = trpc.crm.agentCrm.addTag.useMutation({
    onSuccess: () => { onRefresh(); setCustomTag(""); },
    onError: (e) => toast.error(e.message),
  });
  const removeTag = trpc.crm.agentCrm.removeTag.useMutation({
    onSuccess: onRefresh,
    onError: (e) => toast.error(e.message),
  });

  const PRESET_TAGS = ["agent", "core team", "cancelled", "inactive", "vip", "new", "prospect", TRAILBLAZER_TAG];

  return (
    <div className="space-y-5">
      <Section title="Current Tags">
        {tags.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tags assigned</p>
        ) : (
          <div className="flex flex-wrap gap-2 portal-filters">
            {tags.map((tag) => (
              <Badge key={tag} variant="secondary" className="gap-1.5 pr-1.5">
                {tag === TRAILBLAZER_TAG ? "Trailblazer" : tag}
                {(tag !== TRAILBLAZER_TAG || canWrite) && <button aria-label={`Remove ${tag}`} disabled={removeTag.isPending || addTag.isPending} onClick={() => removeTag.mutate({ userId, tag })} className="hover:text-destructive transition-colors">
                  <X className="h-3 w-3" />
                </button>}
              </Badge>
            ))}
          </div>
        )}
      </Section>

      <Section title="Quick Add">
        <div className="flex flex-wrap gap-2 portal-filters">
          {PRESET_TAGS.filter(t => !tags.includes(t) && (t !== TRAILBLAZER_TAG || canWrite)).map((tag) => (
            <button
              key={tag}
              disabled={addTag.isPending || removeTag.isPending}
              onClick={() => addTag.mutate({ userId, tag })}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed border-muted-foreground/40 text-xs text-muted-foreground hover:border-primary hover:text-primary transition-colors"
            >
              <Plus className="h-3 w-3" />{tag === TRAILBLAZER_TAG ? "Trailblazer" : tag}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Custom Tag">
        <div className="portal-action-row flex flex-col sm:flex-row gap-2">
          <label className="min-w-0 flex-1 text-sm"><span className="mb-1 block">Custom tag</span>
          <Input
            value={customTag}
            onChange={(e) => setCustomTag(e.target.value)}
            placeholder="Type a custom tag..."
            onKeyDown={(e) => { if (e.key === "Enter" && customTag.trim() && (customTag.trim() !== TRAILBLAZER_TAG || canWrite)) addTag.mutate({ userId, tag: customTag.trim() }); }}
          />
          </label>
          <Button size="sm" onClick={() => { if (customTag.trim() && (customTag.trim() !== TRAILBLAZER_TAG || canWrite)) addTag.mutate({ userId, tag: customTag.trim() }); }} disabled={!customTag.trim() || addTag.isPending || (customTag.trim() === TRAILBLAZER_TAG && !canWrite)}>
            Add
          </Button>
        </div>
      </Section>
      {!canWrite && <p className="text-xs text-muted-foreground">Trailblazer changes require an authorised writable administrator and a loaded agent record.</p>}
    </div>
  );
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{title}</h3>
      {children}
    </div>
  );
}

function Field({ label, value, icon, children }: { label: string; value?: string | null; icon?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-0.5">{label}</p>
      <div className="flex items-center gap-1.5">
        {icon && <span className="text-muted-foreground">{icon}</span>}
        {children ?? <p className="text-sm font-medium">{value || <span className="text-muted-foreground font-normal">—</span>}</p>}
      </div>
    </div>
  );
}

function AcademyTab({ userId }: { userId: number }) {
  const { data, isLoading, isError, refetch } = trpc.academy.admin.agentSummary.useQuery({ agentId: userId });
  const formatDateTime = (value: Date | string | null | undefined) => value
    ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "No recorded activity";
  const formatDuration = (seconds: number) => {
    if (!seconds) return "No recorded time";
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours ? `${hours}h ${minutes}m` : `${Math.max(1, minutes)}m`;
  };

  if (isLoading) return <div className="space-y-3">{[1, 2, 3].map(item => <div key={item} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>;
  if (isError || !data) return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
      <p className="font-semibold">Academy information could not be loaded.</p>
      <Button size="sm" variant="outline" className="mt-3" onClick={() => refetch()}><RefreshCw className="mr-1" size={14} />Retry</Button>
    </div>
  );

  const activeAccess = data.access?.status === "active";
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between bg-[#E6F4F1]">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-background p-2 text-primary"><GraduationCap size={20} /></span>
          <div>
            <p className="font-semibold">Academy overview</p>
            <p className="text-sm text-muted-foreground">Read-only activity summary for this agent.</p>
          </div>
        </div>
        <span className={`w-fit rounded-full px-2.5 py-1 text-xs font-semibold ${activeAccess ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>
          {activeAccess ? "Academy access active" : data.access?.status === "revoked" ? "Academy access revoked" : "No Academy access record"}
        </span>
      </div>

      {data.enrolments.length ? (
        <div className="space-y-3">
          {data.enrolments.map((item: any) => (
            <article key={item.enrollment.id} className="rounded-xl border bg-card p-4 portal-panel">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="font-semibold">{item.course.title}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Enrolled {formatDateTime(item.enrollment.enrolledAt)}
                    {item.enrollment.dueDate ? ` · ${item.overdue ? "Overdue" : "Due"} ${new Date(item.enrollment.dueDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : " · No deadline"}
                  </p>
                </div>
                <span className={`w-fit rounded-full px-2 py-1 text-xs font-semibold ${item.enrollment.status === "completed" ? "bg-emerald-100 text-emerald-800" : item.enrollment.status === "waived" ? "bg-sky-100 text-sky-800" : item.overdue ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`}>
                  {item.enrollment.status.replaceAll("_", " ")}
                </span>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-3 min-w-0">
                <div>
                  <p className="text-xs text-muted-foreground">Progress</p>
                  <p className="mt-1 font-semibold">{item.completion.percentage}% · {item.completion.completedRequiredLessons}/{item.completion.requiredLessons} required</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Current section</p>
                  <p className="mt-1 text-sm font-medium">{item.nextLesson?.title || "All required lessons complete"}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Activity</p>
                  <p className="mt-1 text-sm font-medium">{formatDuration(item.activeTimeSeconds)}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(item.lastActivityAt)}</p>
                </div>
              </div>
              {(item.assessment.awaitingMarking > 0 || item.assessment.feedbackPending > 0) && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {item.assessment.awaitingMarking > 0 && <span className="rounded-full bg-sky-100 px-2 py-1 text-xs font-semibold text-sky-800">{item.assessment.awaitingMarking} awaiting marking</span>}
                  {item.assessment.feedbackPending > 0 && <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-800">Feedback acknowledgement pending</span>}
                </div>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed p-6 text-center">
          <p className="font-medium">No Academy courses are assigned to this agent.</p>
          <p className="mt-1 text-sm text-muted-foreground">Enrol courses from Academy Progress &amp; Insights when they are ready to begin.</p>
        </div>
      )}

      <section className="rounded-xl border bg-card p-4 portal-panel">
        <div className="flex items-center justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <div>
            <p className="font-semibold">Recent Academy activity</p>
            <p className="mt-1 text-xs text-muted-foreground">Latest recorded Academy events for this agent.</p>
          </div>
          <Link href="/admin/academy/insights" className="text-sm font-semibold text-primary hover:underline">Open work queue</Link>
        </div>
        {data.recentActivity.length ? (
          <div className="mt-4 space-y-3">
            {data.recentActivity.map((event: any) => (
              <div key={event.id} className="border-l-2 border-[#D9EFEC] pl-3">
                <p className="text-sm leading-5">{event.summary}</p>
                <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(event.createdAt)}</p>
              </div>
            ))}
          </div>
        ) : <p className="mt-3 text-sm text-muted-foreground">No Academy activity has been recorded yet.</p>}
      </section>
    </div>
  );
}

function ActivityTab({ userId }: { userId: number }) {
  const { data, isLoading } = trpc.crm.agentCrm.getActivity.useQuery({ userId });

  if (isLoading) return (
    <div className="space-y-4">
      {[1,2,3,4].map(i => <div key={i} className="h-20 rounded-lg bg-muted animate-pulse" />)}
    </div>
  );

  if (!data) return <p className="text-sm text-muted-foreground">No activity data available.</p>;

  const fmt = (n: number) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
        <div className="rounded-lg border bg-card p-4 space-y-1 portal-panel">
          <p className="text-xs text-muted-foreground">Total Bookings</p>
          <p className="text-2xl font-bold">{data.bookings.total}</p>
          <p className="text-xs text-muted-foreground">{data.bookings.active} active</p>
        </div>
        <div className="rounded-lg border bg-card p-4 space-y-1 portal-panel">
          <p className="text-xs text-muted-foreground">Booking Value</p>
          <p className="text-2xl font-bold">{fmt(data.bookings.totalValue)}</p>
          {data.bookings.lastBookingDate && (
            <p className="text-xs text-muted-foreground">Last: {new Date(data.bookings.lastBookingDate).toLocaleDateString("en-GB")}</p>
          )}
        </div>
        <div className="rounded-lg border bg-card p-4 space-y-1 portal-panel">
          <p className="text-xs text-muted-foreground">Commission Paid</p>
          <p className="text-2xl font-bold">{fmt(data.commissions.totalPaid)}</p>
          <p className="text-xs text-amber-600 dark:text-amber-400">{fmt(data.commissions.outstanding)} outstanding</p>
        </div>
        <div className="rounded-lg border bg-card p-4 space-y-1 portal-panel">
          <p className="text-xs text-muted-foreground">Reimbursements</p>
          <p className="text-2xl font-bold">{fmt(data.reimbursements.paid)}</p>
          <p className="text-xs text-muted-foreground">{fmt(data.reimbursements.pending)} pending</p>
        </div>
      </div>

      {/* Refunds row */}
      {data.refunds.total > 0 && (
        <div className="rounded-lg border bg-card p-4 flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch portal-panel">
          <div>
            <p className="text-xs text-muted-foreground">Refund Requests</p>
            <p className="text-lg font-semibold">{data.refunds.total} total</p>
          </div>
          <div className="text-right">
            <p className="text-xs text-muted-foreground">{data.refunds.completed} completed</p>
            <p className="text-xs text-amber-600 dark:text-amber-400">{data.refunds.pending} pending</p>
          </div>
        </div>
      )}

      {/* Recent bookings */}
      {data.recentBookings.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Recent Bookings</h3>
          <div className="space-y-2">
            {data.recentBookings.map((b: any) => (
              <div key={b.id} className="flex items-center justify-between rounded-md border px-3 py-2 text-sm portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <div>
                  <p className="font-medium">{b.clientName}</p>
                  <p className="text-xs text-muted-foreground">{b.bookingType} · {new Date(b.createdAt).toLocaleDateString("en-GB")}</p>
                </div>
                <div className="text-right">
                  <p className="font-medium">{fmt(parseFloat(b.grossCost ?? 0))}</p>
                  <p className="text-xs text-muted-foreground">{b.currentStage}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Activity feed */}
      {data.feed.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Activity Feed</h3>
          <div className="space-y-2">
            {data.feed.map((item: any, i: number) => (
              <div key={i} className="flex items-start gap-3 text-sm">
                <div className={`mt-1 h-2 w-2 rounded-full flex-shrink-0 ${
                  item.type === "booking" ? "bg-blue-500" :
                  item.type === "commission" ? "bg-emerald-500" :
                  item.type === "refund" ? "bg-amber-500" : "bg-muted-foreground"
                }`} />
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{item.label}</p>
                  <p className="text-xs text-muted-foreground">{item.meta} · {new Date(item.date).toLocaleDateString("en-GB")}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.bookings.total === 0 && data.commissions.totalClaimed === 0 && (
        <p className="text-sm text-muted-foreground text-center py-8">No portal activity recorded for this agent yet.</p>
      )}
    </div>
  );
}

// ─── Team Tab ─────────────────────────────────────────────────────────────────

function TeamTab({ userId, profile, onRefresh }: { userId: number; profile: CrmProfile | null; onRefresh: () => void; }) {
  const utils = trpc.useUtils();
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [teamTier, setTeamTier] = useState("");
  const [teamSub, setTeamSub] = useState("");
  const [teamNotes, setTeamNotes] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [createSearchQuery, setCreateSearchQuery] = useState("");
  const [selectedPartnerIds, setSelectedPartnerIds] = useState<number[]>([]);

  const teamId = profile?.teamId ?? null;

  // Load team data if agent is in a team
  const { data: teamData, isLoading: teamLoading } = trpc.crm.agentCrm.getTeam.useQuery(
    { teamId: teamId! },
    { enabled: !!teamId }
  );

  // Load all agents for the add-member search (also used in create dialog)
  const { data: allAgents } = trpc.crm.agentCrm.list.useQuery(undefined, { enabled: showAddDialog || showCreateDialog });

  const createTeam = trpc.crm.agentCrm.createTeam.useMutation({
    onSuccess: () => { utils.crm.agentCrm.list.invalidate(); onRefresh(); setShowCreateDialog(false); },
  });

  const addMember = trpc.crm.agentCrm.addTeamMember.useMutation({
    onSuccess: () => { utils.crm.agentCrm.getTeam.invalidate(); utils.crm.agentCrm.list.invalidate(); onRefresh(); setShowAddDialog(false); },
  });

  const removeMember = trpc.crm.agentCrm.removeTeamMember.useMutation({
    onSuccess: () => { utils.crm.agentCrm.getTeam.invalidate(); utils.crm.agentCrm.list.invalidate(); onRefresh(); },
  });

  const deleteTeam = trpc.crm.agentCrm.deleteTeam.useMutation({
    onSuccess: () => { utils.crm.agentCrm.list.invalidate(); onRefresh(); },
  });

  const filteredAgents = (allAgents ?? []).filter(a =>
    a.id !== userId &&
    !a.crmProfile?.teamId &&
    (a.name?.toLowerCase().includes(searchQuery.toLowerCase()) || a.email?.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  if (teamLoading && teamId) {
    return <div className="text-sm text-muted-foreground py-6 text-center">Loading team...</div>;
  }

  // Agent is in a team
  if (teamData) {
    return (
      <div className="space-y-5">
        <div className="flex items-start justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <div>
            <h3 className="font-semibold text-base">{teamData.name}</h3>
            <div className="flex gap-2 mt-1 flex-wrap portal-filters">
              {teamData.membershipTier && <Badge variant="secondary">{teamData.membershipTier}</Badge>}
              {teamData.monthlySub && <Badge variant="outline">£{teamData.monthlySub}/mo</Badge>}
            </div>
            {teamData.notes && <p className="text-sm text-muted-foreground mt-2">{teamData.notes}</p>}
          </div>
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => {
            if (confirm("Remove this agent from the team?")) removeMember.mutate({ userId });
          }}>Leave Team</Button>
        </div>

        <div>
          <div className="flex items-center justify-between mb-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <p className="text-sm font-medium text-muted-foreground uppercase tracking-wide">Team Members ({teamData.members.length})</p>
            <Button size="sm" variant="outline" onClick={() => setShowAddDialog(true)}>
              <Plus className="h-3 w-3 mr-1" /> Add Member
            </Button>
          </div>
          <div className="space-y-2">
            {teamData.members.map(m => (
              <div key={m.userId} className="flex items-center justify-between p-3 rounded-lg border bg-card portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch portal-panel">
                <div>
                  <p className="text-sm font-medium">{m.name}</p>
                  <p className="text-xs text-muted-foreground">{m.email}</p>
                </div>
                {m.userId !== userId && (
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive h-7 text-xs"
                    onClick={() => { if (confirm(`Remove ${m.name} from this team?`)) removeMember.mutate({ userId: m.userId }); }}>
                    Remove
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="pt-2 border-t">
          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive text-xs"
            onClick={() => { if (confirm("Delete this entire team? All members will be unlinked.")) deleteTeam.mutate({ teamId: teamData.id }); }}>
            Delete Team
          </Button>
        </div>

        {/* Add member dialog */}
        {showAddDialog && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
            <div className="portal-panel bg-white rounded-xl shadow-xl p-4 sm:p-6 w-full max-w-md mx-4 max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <h3 className="font-semibold mb-4">Add Team Member</h3>
              <input
                className="w-full border rounded-lg px-3 py-2 text-sm mb-3 bg-background"
                placeholder="Search agents..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                autoFocus
              />
              <div className="max-h-60 overflow-y-auto space-y-1">
                {filteredAgents.slice(0, 20).map(a => (
                  <button key={a.id} className="w-full text-left px-3 py-2 rounded-lg hover:bg-accent text-sm"
                    onClick={() => addMember.mutate({ teamId: teamData.id, userId: a.id })}>
                    <span className="font-medium">{a.name}</span>
                    <span className="text-muted-foreground ml-2 text-xs">{a.email}</span>
                  </button>
                ))}
                {filteredAgents.length === 0 && <p className="text-sm text-muted-foreground text-center py-4">No unassigned agents found</p>}
              </div>
              <div className="flex justify-end mt-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <Button variant="outline" size="sm" onClick={() => { setShowAddDialog(false); setSearchQuery(""); }}>Cancel</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Agent is not in a team
  return (
    <div className="space-y-5">
      <div className="text-center py-6 border-2 border-dashed rounded-xl">
        <User className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
        <p className="text-sm font-medium">Not part of a team</p>
        <p className="text-xs text-muted-foreground mt-1 mb-4">Create a new team or add this agent to an existing one</p>
        <Button size="sm" onClick={() => setShowCreateDialog(true)}>
          <Plus className="h-3 w-3 mr-1" /> Create Team
        </Button>
      </div>

      {/* Create team dialog */}
      {showCreateDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-background rounded-xl shadow-xl p-6 w-full max-w-md mx-4 max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <h3 className="font-semibold mb-4">Create New Team</h3>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Team Name *</label>
                <input className="w-full border rounded-lg px-3 py-2 text-sm mt-1 bg-background" placeholder="e.g. Smith Travel Duo"
                  value={teamName} onChange={e => setTeamName(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Membership Tier</label>
                <select className="w-full border rounded-lg px-3 py-2 text-sm mt-1 bg-background"
                  value={teamTier} onChange={e => setTeamTier(e.target.value)}>
                  <option value="">Select tier...</option>
                  <option>Business Duo</option>
                  <option>Business Trio</option>
                  <option>First Class Duo</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Monthly Subscription (£)</label>
                <input className="w-full border rounded-lg px-3 py-2 text-sm mt-1 bg-background" placeholder="e.g. 174"
                  value={teamSub} onChange={e => setTeamSub(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Notes</label>
                <textarea className="w-full border rounded-lg px-3 py-2 text-sm mt-1 bg-background resize-none" rows={2}
                  value={teamNotes} onChange={e => setTeamNotes(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Add Team Members</label>
                <p className="text-xs text-muted-foreground mt-0.5 mb-2">Select the other agent(s) to include alongside the current agent.</p>
                {selectedPartnerIds.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-2">
                    {selectedPartnerIds.map(pid => {
                      const agent = (allAgents ?? []).find(a => a.id === pid);
                      return agent ? (
                        <span key={pid} className="inline-flex items-center gap-1 bg-primary/10 text-primary rounded-full px-2 py-0.5 text-xs font-medium">
                          {agent.name}
                          <button onClick={() => setSelectedPartnerIds(ids => ids.filter(id => id !== pid))} className="hover:text-destructive ml-0.5">×</button>
                        </span>
                      ) : null;
                    })}
                  </div>
                )}
                <input
                  className="w-full border rounded-lg px-3 py-2 text-sm mb-1 bg-background"
                  placeholder="Search agents..."
                  value={createSearchQuery}
                  onChange={e => setCreateSearchQuery(e.target.value)}
                />
                <div className="max-h-36 overflow-y-auto space-y-0.5 border rounded-lg p-1">
                  {(allAgents ?? []).filter(a =>
                    a.id !== userId &&
                    !a.crmProfile?.teamId &&
                    !selectedPartnerIds.includes(a.id) &&
                    (createSearchQuery === "" || a.name?.toLowerCase().includes(createSearchQuery.toLowerCase()) || a.email?.toLowerCase().includes(createSearchQuery.toLowerCase()))
                  ).slice(0, 15).map(a => (
                    <button key={a.id} className="w-full text-left px-3 py-2 rounded-lg hover:bg-accent text-sm"
                      onClick={() => { setSelectedPartnerIds(ids => [...ids, a.id]); setCreateSearchQuery(""); }}>
                      <span className="font-medium">{a.name}</span>
                      <span className="text-muted-foreground ml-2 text-xs">{a.email}</span>
                    </button>
                  ))}
                  {(allAgents ?? []).filter(a => a.id !== userId && !a.crmProfile?.teamId && !selectedPartnerIds.includes(a.id)).length === 0 && (
                    <p className="text-xs text-muted-foreground text-center py-3">No unassigned agents available</p>
                  )}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <Button variant="outline" size="sm" onClick={() => { setShowCreateDialog(false); setSelectedPartnerIds([]); setCreateSearchQuery(""); }}>Cancel</Button>
              <Button size="sm" disabled={!teamName.trim() || createTeam.isPending}
                onClick={() => createTeam.mutate({ name: teamName, membershipTier: teamTier || undefined, monthlySub: teamSub || undefined, notes: teamNotes || undefined, memberUserIds: [userId, ...selectedPartnerIds] })}>
                {createTeam.isPending ? "Creating..." : `Create Team${selectedPartnerIds.length > 0 ? ` (${selectedPartnerIds.length + 1} members)` : ""}`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Status History Tab ───────────────────────────────────────────────────────

const STATUS_LABELS: Record<string, string> = {
  active: "Active",
  paused: "Paused",
  in_notice: "In Notice",
  cancelled: "Cancelled",
  suspended: "Suspended",
};

const STATUS_COLORS: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
  paused: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400",
  in_notice: "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400",
  suspended: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300",
};

function StatusPill({ status }: { status: string | null | undefined }) {
  const s = status ?? "unknown";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[s] ?? "bg-muted text-muted-foreground"}`}>
      {STATUS_LABELS[s] ?? s}
    </span>
  );
}

function StatusHistoryTab({ userId }: { userId: number }) {
  const { data: events = [], isLoading } = trpc.crm.agentCrm.getStatusHistory.useQuery({ userId });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-16 rounded-lg bg-muted animate-pulse" />
        ))}
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <Clock className="h-8 w-8 mx-auto mb-2 opacity-20" />
        <p className="text-sm">No status changes recorded yet</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {events.map((event, idx) => {
        const date = event.createdAt ? new Date(event.createdAt) : null;
        const checklist = Array.isArray(event.cancelChecklist) ? event.cancelChecklist as string[] : [];
        return (
          <div
            key={event.id ?? idx}
            className="relative flex gap-4 pb-3"
          >
            {/* Timeline line */}
            {idx < events.length - 1 && (
              <div className="absolute left-4 top-8 bottom-0 w-px bg-border" />
            )}

            {/* Timeline dot */}
            <div className="flex-shrink-0 w-8 h-8 rounded-full bg-muted border-2 border-border flex items-center justify-center z-10">
              <Clock className="h-3.5 w-3.5 text-muted-foreground" />
            </div>

            {/* Content */}
            <div className="flex-1 min-w-0 bg-card border border-border rounded-lg p-3 shadow-sm portal-panel">
              {/* Header row */}
              <div className="flex items-center gap-2 flex-wrap portal-filters">
                <StatusPill status={event.fromStatus} />
                <ArrowRight className="h-3 w-3 text-muted-foreground flex-shrink-0" />
                <StatusPill status={event.toStatus} />
                <span className="ml-auto text-xs text-muted-foreground whitespace-nowrap">
                  {date ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}
                </span>
              </div>

              {/* Admin */}
              {event.adminName && (
                <p className="text-xs text-muted-foreground mt-1">
                  Changed by <span className="font-medium text-foreground">{event.adminName}</span>
                </p>
              )}

              {/* Date fields */}
              <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-1.5">
                {event.pauseEndsAt && (
                  <p className="text-xs text-muted-foreground">
                    Pause ends: <span className="font-medium text-foreground">
                      {new Date(event.pauseEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  </p>
                )}
                {event.noticeEndsAt && (
                  <p className="text-xs text-muted-foreground">
                    Final date: <span className="font-medium text-foreground">
                      {new Date(event.noticeEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  </p>
                )}
                {event.cancelledAt && (
                  <p className="text-xs text-muted-foreground">
                    Departed: <span className="font-medium text-foreground">
                      {new Date(event.cancelledAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                    </span>
                  </p>
                )}
              </div>

              {/* Checklist (for cancellations) */}
              {checklist.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {checklist.map((item) => (
                    <span key={item} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-muted text-muted-foreground">
                      <CheckSquare className="h-2.5 w-2.5 text-emerald-500" /> {item}
                    </span>
                  ))}
                </div>
              )}

              {/* Notes */}
              {event.notes && (
                <p className="text-xs text-muted-foreground mt-1.5 italic">"{event.notes}"</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Direct Debit Tab ─────────────────────────────────────────────────────────

function DirectDebitTab(props: { userId: number; mandate: any; paymentExempt?: boolean; paymentExemptReason?: string | null }) {
  // Remount forms and mutation state when the selected agent changes.
  return <DirectDebitTabForAgent key={props.userId} {...props} />;
}

function DirectDebitTabForAgent({ userId, paymentExempt: initialPaymentExempt, paymentExemptReason: initialPaymentExemptReason }: { userId: number; mandate: any; paymentExempt?: boolean; paymentExemptReason?: string | null }) {
  const utils = trpc.useUtils();
  const { data: paymentEvents, isLoading } = trpc.gocardless.adminGetPaymentEvents.useQuery(
    { userId },
    { enabled: true }
  );
  const {
    data: ddStatus,
    isLoading: isDdStatusLoading,
    isFetching: isDdStatusFetching,
    isError: isDdStatusError,
    error: ddStatusError,
    refetch: refetchDdStatus,
  } = trpc.gocardless.adminGetDdStatus.useQuery({ userId }, { staleTime: 0, refetchOnMount: "always", retry: false });
  const isDdStatusReadable = !isDdStatusLoading && !isDdStatusFetching && !isDdStatusError && !!ddStatus;
  // A successful null is authoritative: never fall back to an older mandate prop.
  const mandate = ddStatus?.mandate ?? null;
  const subscription = isDdStatusReadable ? ddStatus?.subscription : undefined;
  const {
    data: paymentSchedule,
    isLoading: isPaymentScheduleLoading,
    isFetching: isPaymentScheduleFetching,
    error: paymentScheduleError,
    refetch: refetchPaymentSchedule,
  } = trpc.gocardless.adminGetPaymentSchedule.useQuery({ userId });

  const hasLivePaymentSchedule = (paymentSchedule?.items?.length ?? 0) > 0;
  const canCreateSubscription = isDdStatusReadable && ddStatus?.setup.canCreate === true;
  const canReplaceMandate = isDdStatusReadable && ddStatus?.replacementHistoryAvailable === true;
  const [showCreateSub, setShowCreateSub] = useState(false);
  const [createSubDay, setCreateSubDay] = useState<number>(mandate?.preferredPaymentDay ?? 1);
  const [manualMandateId, setManualMandateId] = useState<string>(mandate?.mandateId ?? "");
  const [showReplaceMandate, setShowReplaceMandate] = useState(false);
  const [replacementMode, setReplacementMode] = useState<"send_link" | "link_existing">("send_link");
  const [replacementMandateId, setReplacementMandateId] = useState("");
  const [replacementPaymentDay, setReplacementPaymentDay] = useState<number>(mandate?.preferredPaymentDay ?? 1);
  const [replacementConfirmed, setReplacementConfirmed] = useState(false);
  useEffect(() => {
    setCreateSubDay(mandate?.preferredPaymentDay ?? 1);
    setManualMandateId(mandate?.mandateId ?? "");
    setReplacementPaymentDay(mandate?.preferredPaymentDay ?? 1);
  }, [mandate?.mandateId, mandate?.preferredPaymentDay]);
  const createSubMutation = trpc.gocardless.adminCreateSubscription.useMutation({
    onSuccess: () => {
      setShowCreateSub(false);
      refetchDdStatus();
      utils.gocardless.adminListMandates.invalidate();
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOverview.invalidate({ userId });
      void utils.gocardless.adminGetCurrentPaymentIssues.invalidate();
    },
  });
  const refreshMutation = trpc.gocardless.adminRefreshMandateStatus.useMutation({
    onSuccess: (data) => {
      refetchDdStatus();
      toast.success(`Mandate status updated: ${data.status}`);
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOverview.invalidate({ userId });
      void utils.gocardless.adminGetCurrentPaymentIssues.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const requestReplacementMutation = trpc.gocardless.adminRequestMandateReplacement.useMutation({
    onSuccess: () => {
      toast.success("A secure Direct Debit update link has been emailed to the agent.");
      setShowReplaceMandate(false);
      setReplacementConfirmed(false);
      refetchDdStatus();
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOverview.invalidate({ userId });
      void utils.gocardless.adminGetCurrentPaymentIssues.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const linkReplacementMutation = trpc.gocardless.adminLinkReplacementMandate.useMutation({
    onSuccess: (data) => {
      toast.success(`Replacement mandate linked (${data.status}). No subscription or payment was created.`);
      setShowReplaceMandate(false);
      setReplacementMandateId("");
      setReplacementConfirmed(false);
      refetchDdStatus();
      utils.gocardless.adminListMandates.invalidate();
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOverview.invalidate({ userId });
      void utils.gocardless.adminGetCurrentPaymentIssues.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const [gcOverrideEmail, setGcOverrideEmail] = useState("");
  const [showGcEmailOverride, setShowGcEmailOverride] = useState(false);
  const [showSendReceipt, setShowSendReceipt] = useState(false);
  const [receiptPaymentId, setReceiptPaymentId] = useState("");
  const [receiptAmountPence, setReceiptAmountPence] = useState("");
  const [receiptDate, setReceiptDate] = useState("");
  const sendReceiptMutation = trpc.gocardless.sendReceipt.useMutation({
    onSuccess: (data) => {
      toast.success(data.message);
      setShowSendReceipt(false);
      setReceiptPaymentId("");
      setReceiptAmountPence("");
      setReceiptDate("");
    },
    onError: (err) => toast.error(err.message),
  });
  const linkByEmailMutation = trpc.gocardless.linkByEmail.useMutation({
    onSuccess: (data) => {
      toast.success(data.message);
      setGcOverrideEmail("");
      setShowGcEmailOverride(false);
      refetchDdStatus();
      refetchPaymentSchedule();
      utils.gocardless.adminListMandates.invalidate();
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOverview.invalidate({ userId });
      void utils.gocardless.adminGetCurrentPaymentIssues.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });

  // Payment Exempt
  const [paymentExemptChecked, setPaymentExemptChecked] = useState<boolean>(initialPaymentExempt ?? false);
  const [paymentExemptReasonText, setPaymentExemptReasonText] = useState<string>(initialPaymentExemptReason ?? "");
  const updateProfileMutation = trpc.crm.agentCrm.updateProfile.useMutation({
    onSuccess: () => {
      toast.success("Payment exemption updated");
      void utils.membershipPayments.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const savePaymentExempt = (exempt: boolean, reason: string) => {
    updateProfileMutation.mutate({ userId, paymentExempt: exempt, paymentExemptReason: reason || null });
  };

  const formatEventType = (type: string) => {
    const map: Record<string, string> = {
      payments_failed: "Payment Failed",
      payments_charged_back: "Payment Charged Back",
      mandates_cancelled: "Mandate Cancelled",
      mandates_failed: "Mandate Failed",
      mandates_expired: "Mandate Expired",
      mandates_consumed: "Mandate Consumed",
    };
    return map[type] ?? type;
  };

  const eventBadgeColor = (type: string) => {
    if (type.includes("failed") || type.includes("charged_back")) return "bg-red-100 text-red-700";
    if (type.includes("cancelled") || type.includes("expired") || type.includes("consumed")) return "bg-orange-100 text-orange-700";
    return "bg-gray-100 text-gray-700";
  };

  return (
    <div className="space-y-6">
      {/* Mandate Status */}
      <div>
        <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
          <CreditCard size={14} />
          Mandate Status
        </h3>
        {isDdStatusError ? (
          <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-medium">The Portal Direct Debit status could not be loaded.</p>
            <p className="mt-1">{ddStatusError?.message ?? "Direct Debit status is currently unreadable."}</p>
            <p className="mt-1">This does not mean there is no mandate in GoCardless. Do not set up another Direct Debit while the status is unreadable.</p>
            <Button size="sm" variant="outline" className="mt-2" onClick={() => void refetchDdStatus()} disabled={isDdStatusFetching}>
              {isDdStatusFetching ? "Retrying…" : "Retry Direct Debit status"}
            </Button>
          </div>
        ) : !isDdStatusReadable ? (
          <div role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">Loading Portal Direct Debit status…</div>
        ) : mandate ? (
          <div className="rounded-lg border p-4 space-y-2 text-sm">
            <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <span className="text-muted-foreground">Status</span>
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                mandate.status === "active" && ddStatus?.setup.complete ? "bg-teal-100 text-teal-800" :
                mandate.status === "pending" ? "bg-blue-100 text-blue-800" :
                mandate.status === "cancelled" ? "bg-red-100 text-red-800" :
                mandate.status === "consumed" ? "bg-orange-100 text-orange-800" :
                "bg-gray-100 text-gray-700"
              }`}>{mandate.status}</span>
            </div>
            {mandate.status === "consumed" && (
              <p className="text-amber-800">Consumed mandate — cannot be reused.</p>
            )}
            {mandate.mandateId && (
              <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <span className="text-muted-foreground">Mandate ID</span>
                <span className="font-mono text-xs">{mandate.mandateId}</span>
              </div>
            )}
            {mandate.preferredPaymentDay && (
              <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <span className="text-muted-foreground">Preferred Payment Day</span>
                <span>{mandate.preferredPaymentDay}{["st","nd","rd"][mandate.preferredPaymentDay - 1] ?? "th"} of month</span>
              </div>
            )}
            {mandate.joiningFeePaidAt && (
              <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <span className="text-muted-foreground">Joining Fee Paid</span>
                <span>{new Date(mandate.joiningFeePaidAt).toLocaleDateString()}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {hasLivePaymentSchedule
              ? "A GoCardless collection schedule is available, but the mandate is not linked in the Portal. Do not set up another Direct Debit."
              : "No Direct Debit mandate is linked in the Portal."}
          </div>
        )}

        {isDdStatusReadable && ddStatus?.setup && (
          <p role={ddStatus.setup.complete ? "status" : "alert"} className={`mt-2 text-xs ${ddStatus.setup.complete ? "text-emerald-700" : "text-amber-900"}`}>{ddStatus.setup.reason}</p>
        )}
        {/* Refresh status button — shown whenever a mandate exists */}
        {isDdStatusReadable && mandate && (
          <div className="mt-2">
            <button
              onClick={() => refreshMutation.mutate({ userId })}
              disabled={refreshMutation.isPending}
              className="text-xs text-blue-600 hover:text-blue-800 underline disabled:opacity-50"
            >
              {refreshMutation.isPending ? "Refreshing..." : "↻ Refresh status from GoCardless"}
            </button>
          </div>
        )}
        <div className="mt-3 rounded-lg border border-dashed border-amber-300 bg-amber-50/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 portal-action-row max-sm:flex-col max-sm:items-stretch">
            <div>
              <p className="text-sm font-medium text-amber-950">Agent has changed the bank account for Direct Debit?</p>
              <p className="mt-0.5 text-xs text-amber-900/80">Request a new GoCardless authorisation, or link one they have already completed. Historic mandate and payment records stay intact.</p>
            </div>
            <Button size="sm" variant="outline" className="border-amber-300 bg-white" onClick={() => setShowReplaceMandate(true)} disabled={!canReplaceMandate}>
              Replace mandate
            </Button>
          </div>
        </div>
        {isDdStatusReadable && ddStatus?.replacementHistoryAvailable === false && (
          <p className="mt-2 text-xs text-amber-900">Replacement history is temporarily unavailable in the Portal. Mandate replacement is disabled until the replacement-history database schema is restored; the mandate, subscription and live collection schedule remain available.</p>
        )}
        {isDdStatusReadable && ddStatus?.replacements?.[0] && (
          <p className="mt-2 text-xs text-muted-foreground">
            Latest replacement: <span className="font-medium">{ddStatus.replacements[0].status}</span>
            {ddStatus.replacements[0].replacementMandateId ? ` · ${ddStatus.replacements[0].replacementMandateId}` : " · awaiting authorisation"}
          </p>
        )}
        {/* Link GC subscription by email — shown when no mandate exists */}
        {isDdStatusReadable && !mandate && (
          <div className="mt-2 space-y-2">
            <button
              onClick={() => linkByEmailMutation.mutate({ userId, overrideEmail: gcOverrideEmail.trim() || undefined })}
              disabled={!isDdStatusReadable || linkByEmailMutation.isPending}
              className="w-full text-sm border border-dashed rounded-lg px-4 py-2 text-blue-700 hover:bg-blue-50 transition-colors disabled:opacity-50"
            >
              {linkByEmailMutation.isPending ? "Searching GoCardless..." : "🔗 Link GC Subscription by Email"}
            </button>
            <p className="text-xs text-muted-foreground">Checks all exact-email GoCardless customer records. Links existing references only; never creates a payment or transfers another agent’s mandate.</p>
            {!showGcEmailOverride ? (
              <button
                onClick={() => setShowGcEmailOverride(true)}
                className="text-xs text-muted-foreground hover:text-foreground underline w-full text-center"
              >
                Agent used a different email in GoCardless?
              </button>
            ) : (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground block">GoCardless email address</label>
                <input
                  type="email"
                  value={gcOverrideEmail}
                  onChange={(e) => setGcOverrideEmail(e.target.value)}
                  placeholder="e.g. christina@gmail.com"
                  className="w-full border rounded px-2 py-1 text-sm bg-background"
                />
                <p className="text-xs text-muted-foreground">Enter the email the agent used when setting up their GoCardless Direct Debit. Leave blank to use their portal email.</p>
              </div>
            )}
          </div>
        )}
        {/* Manual subscription creation — only reusable mandate states, or a provider-verified manual ID. */}
        {canCreateSubscription && (
          <div className="mt-3">
            {!showCreateSub ? (
              <button
                onClick={() => setShowCreateSub(true)}
                className="w-full text-sm border border-dashed rounded-lg px-4 py-2 text-teal-700 hover:bg-teal-50 transition-colors"
              >
                + {mandate ? "Create Subscription Manually" : "Set Up Direct Debit Manually"}
              </button>
            ) : (
              <div className="rounded-lg border p-4 space-y-3 text-sm bg-muted/30">
                <p className="font-medium">Create GoCardless Subscription</p>
                {!mandate && (
                  <div className="space-y-1">
                    <label className="text-muted-foreground text-xs block">GoCardless Mandate ID <span className="text-red-500">*</span></label>
                    <input
                      type="text"
                      value={manualMandateId}
                      onChange={(e) => setManualMandateId(e.target.value)}
                      placeholder="MD01XXXXXXXXXXXXXXXX"
                      className="w-full border rounded px-2 py-1 text-sm bg-background font-mono"
                    />
                    <p className="text-xs text-muted-foreground">Paste the mandate ID from the GoCardless dashboard</p>
                  </div>
                )}
                {ddStatus?.mandate?.scheme === "faster_payments" ? (
                  <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                    <strong>Faster Payments mandate</strong> — payment day selection is not supported for this mandate type. GoCardless will determine the charge date automatically.
                  </p>
                ) : (
                  <div className="flex items-center gap-3">
                    <label className="text-muted-foreground whitespace-nowrap">Payment day:</label>
                    <select
                      value={createSubDay}
                      onChange={(e) => setCreateSubDay(Number(e.target.value))}
                      className="border rounded px-2 py-1 text-sm bg-background"
                    >
                      {[1, 15, 28].map((d) => (
                        <option key={d} value={d}>{d === 1 ? "1st" : d === 15 ? "15th" : "28th"} of month</option>
                      ))}
                    </select>
                  </div>
                )}
                {createSubMutation.error && (
                  <p className="text-red-600 text-xs">{createSubMutation.error.message}</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => createSubMutation.mutate({ userId, dayOfMonth: createSubDay, mandateId: mandate ? undefined : (manualMandateId || undefined) })}
                    disabled={!canCreateSubscription || createSubMutation.isPending || (!mandate && !manualMandateId.trim())}
                    className="px-3 py-1.5 rounded bg-teal-600 text-white text-xs font-medium hover:bg-teal-700 disabled:opacity-50"
                  >
                    {createSubMutation.isPending ? "Creating..." : "Confirm & Create"}
                  </button>
                  <button
                    onClick={() => setShowCreateSub(false)}
                    className="px-3 py-1.5 rounded border text-xs hover:bg-muted"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <Dialog open={showReplaceMandate && canReplaceMandate} onOpenChange={(open) => {
          setShowReplaceMandate(open);
          if (!open) setReplacementConfirmed(false);
        }}>
          <DialogContent className="sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
            <DialogHeader>
              <DialogTitle>Replace Direct Debit mandate</DialogTitle>
              <DialogDescription>
                The prior mandate, subscription and payment history will remain available for audit. This action does not take a payment or create a subscription now.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-1">
              <div className="grid gap-2 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
                <Button type="button" variant={replacementMode === "send_link" ? "default" : "outline"} onClick={() => setReplacementMode("send_link")}>Email secure link</Button>
                <Button type="button" variant={replacementMode === "link_existing" ? "default" : "outline"} onClick={() => setReplacementMode("link_existing")}>Link completed mandate</Button>
              </div>
              {replacementMode === "send_link" ? (
                <div className="rounded-md bg-muted/50 p-3 text-sm">
                  <p className="font-medium">Send a secure GoCardless authorisation link</p>
                  <p className="mt-1 text-muted-foreground">The agent receives an email to update only the bank account used for Direct Debit. The Portal waits for GoCardless to confirm the new mandate.</p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="replacement-mandate-id">New GoCardless mandate ID</Label>
                  <Input id="replacement-mandate-id" value={replacementMandateId} onChange={(event) => setReplacementMandateId(event.target.value)} placeholder="MD01…" className="font-mono" />
                  <p className="text-xs text-muted-foreground">Use only after checking the mandate belongs to this agent in GoCardless.</p>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="replacement-payment-day">Preferred monthly payment day</Label>
                <Select value={String(replacementPaymentDay)} onValueChange={(value) => setReplacementPaymentDay(Number(value))}>
                  <SelectTrigger id="replacement-payment-day"><SelectValue /></SelectTrigger>
                  <SelectContent>{[1, 15, 28].map((day) => <SelectItem key={day} value={String(day)}>{day === 1 ? "1st" : day === 15 ? "15th" : "28th"} of the month</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <label className="flex items-start gap-2 rounded-md border p-3 text-sm cursor-pointer">
                <Checkbox checked={replacementConfirmed} onCheckedChange={(checked) => setReplacementConfirmed(checked === true)} />
                <span>I confirm this changes only the bank account used for the agent’s Direct Debit, not their commission or reimbursement bank details.</span>
              </label>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowReplaceMandate(false)}>Cancel</Button>
              <Button
                disabled={!canReplaceMandate || !replacementConfirmed || requestReplacementMutation.isPending || linkReplacementMutation.isPending || (replacementMode === "link_existing" && !replacementMandateId.trim())}
                onClick={() => replacementMode === "send_link"
                  ? requestReplacementMutation.mutate({ userId, preferredPaymentDay: replacementPaymentDay })
                  : linkReplacementMutation.mutate({ userId, mandateId: replacementMandateId.trim(), preferredPaymentDay: replacementPaymentDay })}
              >
                {requestReplacementMutation.isPending || linkReplacementMutation.isPending ? "Saving…" : replacementMode === "send_link" ? "Email secure link" : "Link mandate"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Subscription */}
      {subscription && (
        <div>
          <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <Calendar size={14} />
            Subscription ({subscription.status})
          </h3>
          <div className="rounded-lg border p-4 space-y-2 text-sm">
            <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <span className="text-muted-foreground">Amount</span>
              <span>{new Intl.NumberFormat("en-GB", { style: "currency", currency: subscription.currency || "GBP" }).format(subscription.amount / 100)} / month</span>
            </div>
            <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <span className="text-muted-foreground">Start Date</span>
              <span>{subscription.startDate}</span>
            </div>
            {subscription.nextChargeDate && (
              <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <span className="text-muted-foreground">Next Charge</span>
                <span>{subscription.nextChargeDate}</span>
              </div>
            )}
            <div className="flex justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
              <span className="text-muted-foreground">Subscription ID</span>
              <span className="font-mono text-xs">{subscription.subscriptionId}</span>
            </div>
          </div>
        </div>
      )}

      {/* Live GoCardless collection schedule */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Calendar size={14} />
            Payment schedule
            <Badge variant="outline" className="text-[10px] font-normal">Live GoCardless</Badge>
          </h3>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() => refetchPaymentSchedule()}
            disabled={isPaymentScheduleFetching}
          >
            {isPaymentScheduleFetching ? "Refreshing…" : "Refresh schedule"}
          </Button>
        </div>

        {isPaymentScheduleLoading ? (
          <div className="rounded-lg border p-4 text-sm text-muted-foreground">Loading GoCardless collection dates…</div>
        ) : paymentScheduleError ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            {paymentScheduleError.message}
          </div>
        ) : paymentSchedule?.unavailableReason ? (
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            {paymentSchedule.unavailableReason}
          </div>
        ) : paymentSchedule?.items?.length ? (
          <div className="space-y-2">
            {paymentSchedule.items.slice(0, 6).map((item) => (
              <div key={`${item.chargeDate}-${item.amount}-${item.paymentId ?? item.source}`} className="rounded-lg border p-3 text-sm">
                <div className="flex items-start justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                  <div>
                    <p className="font-medium">
                      {new Intl.DateTimeFormat("en-GB", {
                        timeZone: "Europe/London",
                        weekday: "long",
                        day: "numeric",
                        month: "long",
                        year: "numeric",
                      }).format(new Date(`${item.chargeDate}T12:00:00Z`))}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {item.source === "payment_timeline" ? "Collection created in GoCardless" : "Next subscription collection"}
                      {item.followsFailure ? " · scheduled after the latest recorded failed collection" : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold">{new Intl.NumberFormat("en-GB", { style: "currency", currency: item.currency || "GBP" }).format(item.amount / 100)}</p>
                    {item.followsFailure && (
                      <Badge className="mt-1 bg-amber-100 text-[10px] text-amber-800 hover:bg-amber-100">Potential retry / recollection</Badge>
                    )}
                  </div>
                </div>
              </div>
            ))}
            {paymentSchedule.latestFailureAt && (
              <p className="px-1 text-xs text-muted-foreground">
                Latest recorded failed collection: {new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric" }).format(new Date(paymentSchedule.latestFailureAt))}.
                A future date is shown only once GoCardless has scheduled it; the Portal does not estimate retry dates.
              </p>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            No future collection date is currently scheduled in GoCardless.
            {paymentSchedule?.latestFailureAt ? " The Portal will not guess a retry date; refresh once GoCardless has created the recollection." : ""}
          </div>
        )}
      </div>

      {/* Send Backdated Receipt */}
      <div>
        <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
          <Mail size={14} />
          Send Backdated Receipt
        </h3>
        {!showSendReceipt ? (
          <button
            onClick={() => setShowSendReceipt(true)}
            className="w-full text-sm border border-dashed rounded-lg px-4 py-2 text-amber-700 hover:bg-amber-50 transition-colors"
          >
            ✉️ Send receipt for a specific payment
          </button>
        ) : (
          <div className="rounded-lg border p-4 space-y-3 text-sm bg-muted/30">
            <p className="font-medium text-sm">Send Backdated Receipt</p>
            <p className="text-xs text-muted-foreground">Use this to manually send a receipt for a payment that was never emailed to the agent.</p>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground block">GoCardless Payment ID</label>
              <input
                type="text"
                value={receiptPaymentId}
                onChange={(e) => setReceiptPaymentId(e.target.value)}
                placeholder="e.g. PM01XM4PBFKK234PA9QZE0M9WC7N"
                className="w-full border rounded px-2 py-1 text-sm bg-background font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground block">Amount (pence, e.g. 8700 for £87.00)</label>
              <input
                type="number"
                value={receiptAmountPence}
                onChange={(e) => setReceiptAmountPence(e.target.value)}
                placeholder="8700"
                className="w-full border rounded px-2 py-1 text-sm bg-background"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground block">Payment Date (e.g. 29 June 2026)</label>
              <input
                type="text"
                value={receiptDate}
                onChange={(e) => setReceiptDate(e.target.value)}
                placeholder="29 June 2026"
                className="w-full border rounded px-2 py-1 text-sm bg-background"
              />
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => sendReceiptMutation.mutate({
                  paymentId: receiptPaymentId.trim(),
                  userId,
                  amountPence: parseInt(receiptAmountPence, 10),
                  paymentDate: receiptDate.trim(),
                })}
                disabled={sendReceiptMutation.isPending || !receiptPaymentId.trim() || !receiptAmountPence || !receiptDate.trim()}
                className="flex-1 text-sm bg-amber-600 text-white rounded-lg px-4 py-2 hover:bg-amber-700 transition-colors disabled:opacity-50"
              >
                {sendReceiptMutation.isPending ? "Sending..." : "Send Receipt"}
              </button>
              <button
                onClick={() => { setShowSendReceipt(false); setReceiptPaymentId(""); setReceiptAmountPence(""); setReceiptDate(""); }}
                className="text-sm border rounded-lg px-4 py-2 hover:bg-muted transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Payment Event History */}
      <div>
        <div className="mb-3 flex items-start justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Clock size={14} />
            Payment Event History
          </h3>
          <p className="max-w-sm text-right text-[11px] leading-snug text-muted-foreground">
            One lifecycle update is shown for each GoCardless payment status. Separate retry payments remain listed individually.
          </p>
        </div>
        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading...</div>
        ) : !paymentEvents || paymentEvents.length === 0 ? (
          <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            No payment events recorded.
          </div>
        ) : (
          <div className="rounded-lg border overflow-hidden">
            <div className="portal-table-scroll"><Table className="min-w-[640px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs">Date</TableHead>
                  <TableHead className="text-xs">Event</TableHead>
                  <TableHead className="text-xs">Amount</TableHead>
                  <TableHead className="text-xs">Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paymentEvents.map((ev: any) => (
                  <TableRow key={ev.id}>
                    <TableCell className="text-xs">{new Date(ev.occurredAt).toLocaleDateString()}</TableCell>
                    <TableCell>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${eventBadgeColor(ev.eventType)}`}>
                        {formatEventType(ev.eventType)}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {ev.amount != null ? `£${(ev.amount / 100).toFixed(2)}` : "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-[200px] truncate">
                      {ev.failureDescription ?? ev.failureReason ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          </div>
        )}
      </div>
      {/* Payment Exemption */}
      <div className="rounded-lg border p-4 space-y-3">
        <div className="flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <ShieldOff size={14} />
              Payment Exempt
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">Enable for Duo/Trio secondary members covered by the lead agent's subscription.</p>
          </div>
          <Switch
            checked={paymentExemptChecked}
            disabled={updateProfileMutation.isPending}
            onCheckedChange={(checked) => {
              setPaymentExemptChecked(checked);
              if (!checked) savePaymentExempt(false, "");
            }}
          />
        </div>
        {paymentExemptChecked && (
          <div className="space-y-2">
            <label className="text-xs text-muted-foreground">Reason (e.g. "Duo secondary — covered by Jane Smith")</label>
            <div className="flex gap-2">
              <input
                className="flex-1 rounded-md border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                placeholder="Covered by lead agent..."
                value={paymentExemptReasonText}
                onChange={(e) => setPaymentExemptReasonText(e.target.value)}
                maxLength={255}
              />
              <button
                onClick={() => savePaymentExempt(true, paymentExemptReasonText)}
                disabled={updateProfileMutation.isPending}
                className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 text-xs font-medium hover:bg-primary/90 disabled:opacity-50"
              >
                {updateProfileMutation.isPending ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Admin Onboarding Checklist Tab ──────────────────────────────────────────

const ONBOARDING_STEPS = [
  { key: "academyAccessApproved" as const, label: "Approve JLT Academy Access", description: "Confirm onboarding is complete, then give the agent access to JLT Academy and assign the core pathway." },
  { key: "jltEmailSetup" as const, label: "Set Up JLT Email", description: "Create the @thejltgroup.co.uk email address based on the agent's preference and configure forwarding." },
  { key: "idDocsReviewed" as const, label: "Review ID Documents", description: "Verify the agent's photo ID and proof of address uploaded during onboarding." },
  { key: "contractReviewed" as const, label: "Review Contract", description: "Confirm the signed membership contract is complete and all details are correct." },
  { key: "portalAccessApproved" as const, label: "Approve Portal Access", description: "Activate the agent's portal access once all other steps are complete." },
  { key: "ddSubscriptionCreated" as const, label: "Set Up Direct Debit Subscription", description: "Create the GoCardless subscription for the agent's monthly membership fee." },
];

type ChecklistKey = typeof ONBOARDING_STEPS[number]["key"];

function AdminOnboardingChecklistTab(props: {
  userId: number; agentName: string; agentEmail: string; paymentExempt: boolean; open: boolean; onRefresh: () => void;
}) {
  const { user: actor } = useAuth();
  const actorKey = `${actor?.id}:${actor?.role}`;
  return <AdminOnboardingChecklistForAgent key={`${actorKey}:${props.userId}`} {...props} actorKey={actorKey} />;
}

function AdminOnboardingChecklistForAgent({ userId, agentName, agentEmail, paymentExempt, open, onRefresh, actorKey }: {
  userId: number; agentName: string; agentEmail: string; paymentExempt: boolean; open: boolean; onRefresh: () => void; actorKey: string;
}) {
  const utils = trpc.useUtils();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const read = useOwnedCallQuery(`admin-onboarding:${actorKey}:${userId}`, async () => {
    const [checklist, ddStatus] = await Promise.all([
      utils.client.crm.agentCrm.getOnboardingChecklist.query({ userId }),
      utils.client.gocardless.adminGetDdStatus.query({ userId }),
    ]);
    return { checklist, ddStatus };
  }, open);
  const checklist = read.data?.checklist;
  const ddStatus = read.data?.ddStatus;
  const isLoading = read.isLoading;
  const ddReady = !read.isFetching && !read.error && ddStatus?.setup.complete === true;
  const ddExempt = paymentExempt || ddStatus?.setup.status === "exempt";
  const canCreateSubscription = !read.isFetching && !read.error && ddStatus?.setup.canCreate === true;
  const refetchDd = read.refetch;
  // Check for pending team invites for this agent
  const { data: pendingInvite } = trpc.join.adminGetPendingInviteForAgent.useQuery(
    { userId },
    { enabled: open }
  );
  const resendInvite = trpc.join.adminResendTeamInvite.useMutation({
    onSuccess: () => {
      toast.success(`Secure contract-signing link sent to ${agentEmail}`);
      utils.join.adminGetPendingInviteForAgent.invalidate({ userId });
    },
    onError: (e) => toast.error(e.message),
  });
  const [subPaymentDay, setSubPaymentDay] = useState<string>("1");
  const [showSubForm, setShowSubForm] = useState(false);
  const createSub = trpc.gocardless.adminCreateSubscription.useMutation();
  const emptyState: Record<ChecklistKey, boolean> = {
    academyAccessApproved: false, jltEmailSetup: false, idDocsReviewed: false,
    contractReviewed: false, portalAccessApproved: false, ddSubscriptionCreated: false,
  };
  const [localState, setLocalState] = useState(emptyState);
  useEffect(() => {
    if (checklist !== undefined) setLocalState({
      academyAccessApproved: checklist?.academyAccessApproved ?? false,
      jltEmailSetup: checklist?.jltEmailSetup ?? false,
      idDocsReviewed: checklist?.idDocsReviewed ?? false,
      contractReviewed: checklist?.contractReviewed ?? false,
      portalAccessApproved: checklist?.portalAccessApproved ?? false,
      ddSubscriptionCreated: false, // completion is always fresh server evidence, never a manual tick
    });
    setShowSubForm(false);
  }, [checklist, ddStatus]);
  const visibleState = { ...localState, ddSubscriptionCreated: ddReady };
  const updateChecklist = trpc.crm.agentCrm.updateOnboardingChecklist.useMutation();
  const activatePortal = trpc.users.activatePortalAccess.useMutation();

  async function handleToggle(key: ChecklistKey, value: boolean) {
    if (key === "ddSubscriptionCreated" || updateChecklist.isPending || read.isFetching || read.error) return;
    const previous = localState;
    setLocalState({ ...localState, [key]: value });
    try {
      await updateChecklist.mutateAsync({ userId, [key]: value });
      if (!alive.current) return;
      if (key === "portalAccessApproved" && value) {
        try { await activatePortal.mutateAsync({ userId }); }
        catch (error) {
          if (alive.current) setLocalState(previous);
          throw error;
        }
      }
      if (!alive.current) return;
      void utils.crm.agentCrm.getOnboardingChecklist.invalidate({ userId });
      await refetchDd();
      if (alive.current) onRefresh();
    } catch (error) {
      if (!alive.current) return;
      setLocalState(previous);
      toast.error(error instanceof Error ? error.message : "Checklist update failed");
    }
  }

  async function handleCreateSubscription() {
    if (!canCreateSubscription || createSub.isPending) return;
    try {
      await createSub.mutateAsync({ userId, dayOfMonth: parseInt(subPaymentDay) });
      if (!alive.current) return;
      const fresh = await refetchDd();
      if (!alive.current) return;
      if (fresh?.data.ddStatus.setup.complete) {
        await updateChecklist.mutateAsync({ userId, ddSubscriptionCreated: true });
        if (!alive.current) return;
        toast.success("Current recurring subscription verified");
      }
      setShowSubForm(false);
      void utils.membershipPayments.invalidate();
      void utils.crm.agentCrm.getOnboardingChecklist.invalidate({ userId });
      onRefresh();
    } catch (error) {
      if (alive.current) toast.error(error instanceof Error ? error.message : "Subscription setup could not be completed");
    }
  }

  const onboardingSteps = ddExempt
    ? ONBOARDING_STEPS.filter((step) => step.key !== "ddSubscriptionCreated")
    : ONBOARDING_STEPS;
  const completedCount = onboardingSteps.filter((step) => visibleState[step.key]).length;
  const totalCount = onboardingSteps.length;
  const allComplete = !read.isFetching && !read.error && completedCount === totalCount;

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1,2,3,4,5,6].map(i => <div key={i} className="h-16 rounded-lg bg-muted animate-pulse" />)}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {read.error && <div role="alert" className="rounded-lg border border-amber-300 p-4 text-sm text-amber-900">Current onboarding and Direct Debit status could not be loaded. Saved ticks do not verify subscription setup. <Button size="sm" variant="outline" onClick={() => void refetchDd()}>Retry status</Button></div>}
      {/* Pending invite banner */}
      {pendingInvite && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-700 p-4">
          <div className="flex items-start justify-between gap-3 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-amber-800 dark:text-amber-400 flex items-center gap-2">
                <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                Contract signature required
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-500 mt-1">
                {agentName} is covered by a team membership but has not yet signed their own agreement.
                Send a fresh secure signing link, then review the completed contract before approving portal access.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0 border-amber-400 text-amber-800 hover:bg-amber-100 dark:text-amber-400 dark:border-amber-600 dark:hover:bg-amber-900/30"
              disabled={resendInvite.isPending}
              onClick={() => resendInvite.mutate({
                userId: pendingInvite.leaderId,
                invitedEmail: agentEmail,
                origin: window.location.origin,
              })}
            >
              {resendInvite.isPending ? "Sending link..." : "Send contract for signing"}
            </Button>
          </div>
        </div>
      )}

      {/* Progress header */}
      <div className={`rounded-xl p-4 ${allComplete ? "bg-emerald-50 border border-emerald-200" : "bg-muted/50 border border-border"}`}>
        <div className="flex items-center justify-between mb-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            {allComplete
              ? <CheckCircle2 size={15} className="text-emerald-600" />
              : <Clock size={15} className="text-amber-500" />}
            Admin Onboarding Checklist
          </h3>
          <span className={`text-xs font-medium ${allComplete ? "text-emerald-700" : "text-muted-foreground"}`}>
            {completedCount}/{totalCount} complete
          </span>
        </div>
        <div className="w-full bg-white/60 rounded-full h-1.5 border border-border/40">
          <div
            className="h-1.5 rounded-full transition-all duration-500"
            style={{
              width: `${(completedCount / totalCount) * 100}%`,
              background: allComplete ? "#10b981" : "#70FFE8",
            }}
          />
        </div>
        {allComplete && (
          <p className="text-xs text-emerald-700 mt-2 font-medium">
            All onboarding steps complete for {agentName}.
          </p>
        )}
        {checklist?.updatedAt && checklist?.updatedByName && (
          <p className="text-xs text-muted-foreground mt-1.5">
            Last updated {new Date(checklist.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} by {checklist.updatedByName}
          </p>
        )}
      </div>

      {/* Checklist items */}
      <div className="space-y-2">
        {onboardingSteps.map((step, idx) => {
          const done = visibleState[step.key];
          const isPortalStep = step.key === "portalAccessApproved";
          const isDdStep = step.key === "ddSubscriptionCreated";
          const isEmailStep = step.key === "jltEmailSetup";
          const mandate = ddStatus?.mandate;
          const subscription = ddStatus?.subscription;
          const mandateStatusColor = {
            active: ddReady ? "text-emerald-600 bg-emerald-50" : "text-gray-600 bg-gray-50",
            submitted: "text-blue-600 bg-blue-50",
            pending_submission: "text-amber-600 bg-amber-50",
            pending: "text-amber-600 bg-amber-50",
            cancelled: "text-red-600 bg-red-50",
            failed: "text-red-600 bg-red-50",
            expired: "text-gray-600 bg-gray-50",
            consumed: "text-orange-700 bg-orange-50",
            blocked: "text-red-600 bg-red-50",
            suspended_by_payer: "text-orange-700 bg-orange-50",
            pending_customer_approval: "text-amber-600 bg-amber-50",
          } as Record<string, string>;
          return (
            <div
              key={step.key}
              className={`rounded-lg border p-4 transition-all ${done ? "border-emerald-200 bg-emerald-50/50" : "border-border bg-card"}`}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5">
                  <Checkbox
                    id={`checklist-${step.key}`}
                    checked={done}
                    disabled={isDdStep || updateChecklist.isPending || read.isFetching || !!read.error}
                    onCheckedChange={(v) => handleToggle(step.key, !!v)}
                    className={done ? "border-emerald-500 data-[state=checked]:bg-emerald-500" : ""}
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <label
                    htmlFor={`checklist-${step.key}`}
                    className={`text-sm font-medium cursor-pointer flex items-center gap-2 ${done ? "line-through text-muted-foreground" : ""}`}
                  >
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold shrink-0"
                      style={{ background: done ? "#10b981" : "#e5e7eb", color: done ? "white" : "#6b7280" }}>
                      {idx + 1}
                    </span>
                    {step.label}
                    {isPortalStep && !done && (
                      <span className="text-xs text-amber-600 font-normal">(activates portal)</span>
                    )}
                  </label>
                  <p className="text-xs text-muted-foreground mt-0.5 ml-7">{step.description}</p>

                  {/* Inline JLT email preference display */}
                  {isEmailStep && (checklist as any)?.jltEmailPreference && (
                    <div className="ml-7 mt-2 flex items-center gap-2">
                      <Mail size={12} className="text-muted-foreground shrink-0" />
                      <span className="text-xs text-muted-foreground">Requested email:</span>
                      <span className="text-xs font-semibold text-foreground font-mono">{(checklist as any).jltEmailPreference}</span>
                    </div>
                  )}

                  {/* Inline DD subscription panel */}
                  {isDdStep && (
                    <div className="ml-7 mt-3 space-y-2">
                      <p role={ddReady ? "status" : "alert"} className={`text-xs ${ddReady ? "text-emerald-700" : "text-amber-800"}`}>
                        {read.error ? `Direct Debit status could not be verified: ${read.error.message}` : ddStatus?.setup.reason ?? "Direct Debit verification is unavailable. Do not create another subscription."}
                      </p>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void refetchDd()} disabled={read.isFetching}>Refresh setup status</Button>
                      {/* Mandate status row */}
                      {mandate ? (
                        <div className="flex items-center gap-2 flex-wrap portal-filters">
                          <span className="text-xs text-muted-foreground">Mandate:</span>
                          <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${mandateStatusColor[mandate.status] ?? "text-gray-600 bg-gray-50"}`}>
                            {mandate.status}
                          </span>
                          {mandate.preferredPaymentDay && (
                            <span className="text-xs text-muted-foreground">· Payment day: {mandate.preferredPaymentDay === 1 ? "1st" : mandate.preferredPaymentDay === 15 ? "15th" : "28th"} of month</span>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-amber-600">No mandate found — agent has not completed DD setup.</p>
                      )}
                      {mandate?.status === "consumed" && (
                        <p className="text-xs text-amber-800">Consumed mandate — cannot be reused.</p>
                      )}

                      {/* Subscription already exists */}
                      {ddReady && subscription ? (
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={13} className="text-emerald-500" />
                          <span className="text-xs text-emerald-700 font-medium">Subscription active — £{(subscription.amount / 100).toFixed(2)}/mo, {subscription.dayOfMonth === 1 ? "1st" : subscription.dayOfMonth === 15 ? "15th" : "28th"} of month</span>
                        </div>
                      ) : canCreateSubscription && mandate && !showSubForm ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs gap-1.5"
                          onClick={() => {
                            setSubPaymentDay(String(mandate.preferredPaymentDay ?? 1));
                            setShowSubForm(true);
                          }}
                        >
                          <Plus size={12} /> Create Subscription
                        </Button>
                      ) : canCreateSubscription && mandate && showSubForm ? (
                        <div className="flex items-center gap-2 flex-wrap portal-filters">
                          <span className="text-xs text-muted-foreground">Payment day:</span>
                          <Select value={subPaymentDay} onValueChange={setSubPaymentDay}>
                            <SelectTrigger className="h-7 w-28 text-xs max-sm:w-full max-sm:max-w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="1">1st of month</SelectItem>
                              <SelectItem value="15">15th of month</SelectItem>
                              <SelectItem value="28">28th of month</SelectItem>
                            </SelectContent>
                          </Select>
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={!canCreateSubscription || createSub.isPending}
                            onClick={() => void handleCreateSubscription()}
                          >
                            {createSub.isPending ? "Creating..." : "Confirm"}
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setShowSubForm(false)}>Cancel</Button>
                        </div>
                      ) : null}
                    </div>
                  )}

                  {/* If DD step is done, show subscription summary */}
                  {isDdStep && done && subscription && (
                    <div className="ml-7 mt-1 flex items-center gap-2">
                      <span className="text-xs text-emerald-600">£{(subscription.amount / 100).toFixed(2)}/mo · {subscription.dayOfMonth === 1 ? "1st" : subscription.dayOfMonth === 15 ? "15th" : "28th"} of month</span>
                    </div>
                  )}
                </div>
                {done && <CheckCircle2 size={15} className="text-emerald-500 shrink-0 mt-0.5" />}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground text-center">
        Ticking "Approve Portal Access" will automatically activate the agent's portal login.
      </p>
    </div>
  );
}


// ─── Agent CRM Notes Tab ──────────────────────────────────────────────────────
function AgentNotesTab({ userId }: { userId: number }) {
  const [noteText, setNoteText] = useState("");
  const utils = trpc.useUtils();
  const { data: notes = [], isLoading } = trpc.crm.agentNotes.list.useQuery({ agentUserId: userId });
  const addNote = trpc.crm.agentNotes.add.useMutation({
    onSuccess: () => {
      setNoteText("");
      utils.crm.agentNotes.list.invalidate({ agentUserId: userId });
    },
    onError: (err) => toast.error(err.message),
  });

  function handleSubmit() {
    const trimmed = noteText.trim();
    addNote.mutate({ agentUserId: userId, content: trimmed });
  }

  return (
    <div className="space-y-5">
      {/* Input area */}
      <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-700 p-4 space-y-3">
        <p className="text-xs font-semibold text-amber-800 dark:text-amber-400 uppercase tracking-wide">Add a note</p>
        <Textarea
          placeholder="Record a call, meeting, or general note about this agent…"
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          rows={3}
          className="text-sm resize-none bg-white dark:bg-background"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSubmit();
          }}
        />
        <div className="flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <span className="text-xs text-muted-foreground">Ctrl+Enter to submit</span>
          <Button
            size="sm"
            onClick={handleSubmit}
            className="bg-amber-600 hover:bg-amber-700 text-white"
          >
            {addNote.isPending ? "Saving…" : "Add Note"}
          </Button>
        </div>
      </div>

      {/* Notes list */}
      {isLoading ? (
        <p className="text-sm text-muted-foreground text-center py-4">Loading notes…</p>
      ) : notes.length === 0 ? (
        <div className="rounded-lg border border-dashed border-amber-300 dark:border-amber-700 p-8 text-center">
          <p className="text-sm text-muted-foreground">No notes yet. Add the first note above.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {notes.map((note) => (
            <div
              key={note.id}
              className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/10 p-4"
            >
              <NoteContent content={note.content} />
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-500 font-medium">
                {new Date(note.createdAt).toLocaleString("en-GB", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })} — {note.authorName ?? "Admin"}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Agent Engagement Tab ─────────────────────────────────────────────────────
// Engagement interactions are mirrored to CRM Notes when logged from the Hub;
// this focused view preserves the operational status and next follow-up date.
function AgentEngagementTab({ userId }: { userId: number }) {
  const { data: cases = [], isLoading } = trpc.agentDevelopment.admin.engagementForAgent.useQuery({ agentId: userId });

  if (isLoading) return <p className="py-6 text-center text-sm text-muted-foreground">Loading engagement history…</p>;
  if (!cases.length) return <div className="rounded-xl border border-dashed p-8 text-center"><p className="font-medium">No engagement case is open for this agent.</p><p className="mt-1 text-sm text-muted-foreground">Open and manage proactive check-ins from the Agent Engagement Hub.</p><Link href="/admin/agent-engagement" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Open Agent Engagement <ArrowRight size={14} /></Link></div>;

  return <div className="space-y-4">{cases.map((caseRecord: any) => <div key={caseRecord.id} className="rounded-xl border p-4"><div className="flex flex-wrap items-start justify-between gap-3 portal-action-row max-sm:flex-col max-sm:items-stretch"><div><div className="flex items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${caseRecord.status === "active" ? "bg-rose-100 text-rose-800" : caseRecord.status === "waiting" ? "bg-amber-100 text-amber-800" : caseRecord.status === "monitoring" ? "bg-blue-100 text-blue-800" : "bg-muted text-muted-foreground"}`}>{caseRecord.status}</span><span className="text-xs text-muted-foreground">Opened {new Date(caseRecord.openedAt).toLocaleDateString("en-GB")}</span></div><p className="mt-3 text-sm font-semibold">Engagement reason</p><p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{caseRecord.riskReason}</p></div>{caseRecord.nextFollowUpAt && <div className="rounded-lg bg-muted px-3 py-2 text-xs"><span className="block text-muted-foreground">Next follow-up</span><strong>{new Date(caseRecord.nextFollowUpAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</strong></div>}</div><div className="mt-4 border-t pt-4"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contact history</p>{caseRecord.interactions.length ? <div className="mt-3 space-y-3">{caseRecord.interactions.map((interaction: any) => <div key={interaction.id} className="rounded-lg bg-muted/35 p-3"><p className="text-xs font-semibold capitalize">{interaction.channel} <span className="font-normal text-muted-foreground">· {new Date(interaction.occurredAt).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span></p><p className="mt-1 whitespace-pre-line text-sm">{interaction.summary}</p>{interaction.outcome && <p className="mt-2 text-xs text-muted-foreground"><strong>Outcome:</strong> {interaction.outcome}</p>}</div>)}</div> : <p className="mt-2 text-sm text-muted-foreground">No check-ins have been logged yet.</p>}</div><Link href="/admin/agent-engagement" className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Manage in Engagement Hub <ArrowRight size={14} /></Link></div>)}</div>;
}



// ─── F&F Voucher Admin Tab ────────────────────────────────────────────────────
function FnfVoucherAdminTab({ userId, agentName }: { userId: number; agentName: string }) {
  const utils = trpc.useUtils();
  const { data: balance, isLoading: balanceLoading } = trpc.fnf.getBalanceForAgent.useQuery({ agentId: userId });
  const { data: log = [], isLoading: logLoading } = trpc.fnf.getUseLog.useQuery({ agentId: userId });

  const [showTopUp, setShowTopUp] = useState(false);
  const [topUpCount, setTopUpCount] = useState("1");
  const [topUpRenewsAt, setTopUpRenewsAt] = useState("2027-06-01");
  const [topUpNote, setTopUpNote] = useState("");

  const topUp = trpc.fnf.topUp.useMutation({
    onSuccess: () => {
      utils.fnf.getBalanceForAgent.invalidate({ agentId: userId });
      utils.fnf.getUseLog.invalidate({ agentId: userId });
      toast.success(`Voucher(s) added for ${agentName}`);
      setShowTopUp(false);
      setTopUpCount("1");
      setTopUpNote("");
    },
    onError: (e: any) => toast.error(e.message || "Failed to add vouchers"),
  });

  const handleTopUp = () => {
    const count = parseInt(topUpCount);
    if (isNaN(count) || count < 1) { toast.error("Enter a valid count"); return; }
    if (!topUpRenewsAt) { toast.error("Enter a renewal date"); return; }
    topUp.mutate({ agentId: userId, count, renewsAt: topUpRenewsAt, note: topUpNote || undefined });
  };

  return (
    <div className="space-y-5">
      {/* Balance summary */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <span className="flex items-center gap-2">
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="#db2777" stroke="#db2777" strokeWidth="0"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              Friends &amp; Family Vouchers
            </span>
            <button
              onClick={() => setShowTopUp(!showTopUp)}
              className="text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors"
              style={{ background: '#db2777', color: '#fff' }}
            >
              + Add Vouchers
            </button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {balanceLoading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : !balance?.hasAllocation ? (
            <div className="rounded-lg p-3 text-sm" style={{ background: '#fef2f2', color: '#991b1b' }}>
              No active allocation. Use "Add Vouchers" to create one.
            </div>
          ) : (
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-3 min-w-0">
              <div className="rounded-lg p-3 text-center" style={{ background: '#fce7f3' }}>
                <p className="text-2xl font-bold" style={{ color: '#db2777' }}>{balance.totalGranted}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Total granted</p>
              </div>
              <div className="rounded-lg p-3 text-center" style={{ background: '#fce7f3' }}>
                <p className="text-2xl font-bold" style={{ color: '#9d174d' }}>{balance.used}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Used</p>
              </div>
              <div className="rounded-lg p-3 text-center" style={{ background: balance.remaining > 0 ? '#dcfce7' : '#fee2e2' }}>
                <p className="text-2xl font-bold" style={{ color: balance.remaining > 0 ? '#166534' : '#991b1b' }}>{balance.remaining}</p>
                <p className="text-xs text-muted-foreground mt-0.5">Remaining</p>
              </div>
            </div>
          )}
          {balance?.renewsAt && (
            <p className="text-xs text-muted-foreground">
              Current allocation renews / expires: <strong>{format(new Date(balance.renewsAt), "d MMM yyyy")}</strong>
            </p>
          )}

          {/* Top-up form */}
          {showTopUp && (
            <div className="rounded-lg border p-4 space-y-3 mt-2" style={{ background: '#fdf2f8', borderColor: '#f9a8d4' }}>
              <p className="text-sm font-semibold" style={{ color: '#9d174d' }}>Add Vouchers</p>
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
                <div>
                  <label className="text-xs text-muted-foreground">Number of vouchers</label>
                  <Input
                    type="number"
                    min="1"
                    max="20"
                    value={topUpCount}
                    onChange={(e) => setTopUpCount(e.target.value)}
                    className="h-8 text-sm mt-0.5"
                  />
                </div>
                <div>
                  <label className="text-xs text-muted-foreground">Expires / renews on</label>
                  <Input
                    type="date"
                    value={topUpRenewsAt}
                    onChange={(e) => setTopUpRenewsAt(e.target.value)}
                    className="h-8 text-sm mt-0.5"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Note (optional)</label>
                <Input
                  placeholder="e.g. Bonus voucher for top performer"
                  value={topUpNote}
                  onChange={(e) => setTopUpNote(e.target.value)}
                  className="h-8 text-sm mt-0.5"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleTopUp}
                  disabled={topUp.isPending}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50"
                  style={{ background: '#db2777', color: '#fff' }}
                >
                  {topUp.isPending ? "Adding..." : "Add Vouchers"}
                </button>
                <button
                  onClick={() => setShowTopUp(false)}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold border"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Use log */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Voucher Use History</CardTitle>
        </CardHeader>
        <CardContent>
          {logLoading ? (
            <p className="text-sm text-muted-foreground">Loading...</p>
          ) : log.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">No vouchers used yet.</p>
          ) : (
            <div className="space-y-2">
              {(log as any[]).map((use) => (
                <div key={use.id} className="rounded-lg border p-3 text-xs space-y-1" style={{ background: use.removedAt ? '#f9fafb' : '#fdf2f8', borderColor: use.removedAt ? '#e5e7eb' : '#f9a8d4' }}>
                  <div className="flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                    <span className="font-semibold">
                      {use.clientName ?? `Booking #${use.bookingId}`}
                      {use.topdogRef ? ` · ${use.topdogRef}` : ""}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      style={{ background: use.removedAt ? '#f3f4f6' : '#fce7f3', color: use.removedAt ? '#6b7280' : '#9d174d' }}
                    >
                      {use.removedAt ? "Removed" : "Active"}
                    </span>
                  </div>
                  <p className="text-muted-foreground">
                    Applied {format(new Date(use.appliedAt), "d MMM yyyy")}
                    {use.appliedByName ? ` by ${use.appliedByName}` : ""}
                  </p>
                  {use.removedAt && (
                    <p className="text-muted-foreground">
                      Removed {format(new Date(use.removedAt), "d MMM yyyy")} — voucher returned
                    </p>
                  )}
                  <p className="text-muted-foreground">
                    Allocation expires: {format(new Date(use.allocationRenewsAt), "d MMM yyyy")}
                  </p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
