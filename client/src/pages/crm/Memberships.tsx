import { useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Progress } from "@/components/ui/progress";
import { OFFBOARDING_SYSTEM_ITEMS, getOffboardingChecklist, readOffboardingChecklist, toggleOffboardingItem } from "@shared/offboarding-checklist";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Users, PauseCircle, AlertTriangle, XCircle, ShieldOff,
  CheckCircle2, Clock, CalendarDays, ChevronRight, RotateCcw,
  UserPlus, ArrowRight, Mail, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Link, useSearch } from "wouter";
import MembershipPaymentIssues from "./MembershipPaymentIssues";
import { HQ_MEMBERSHIP_ATTENTION, hqAttentionParam } from "@shared/management-hq-attention-links";

// ── Helpers ──────────────────────────────────────────────────────────────────

function daysUntil(date: Date | string | null | undefined): number | null {
  if (!date) return null;
  const d = new Date(date);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.ceil((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function DaysChip({ days }: { days: number | null }) {
  if (days === null) return <span className="text-muted-foreground text-xs">No date set</span>;
  if (days < 0) return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">
      <AlertTriangle className="h-3 w-3" /> {Math.abs(days)}d overdue
    </span>
  );
  if (days === 0) return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400">
      Today
    </span>
  );
  if (days <= 7) return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
      <Clock className="h-3 w-3" /> {days}d
    </span>
  );
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-muted text-muted-foreground">
      <CalendarDays className="h-3 w-3" /> {days}d
    </span>
  );
}

// ── Stat Card ─────────────────────────────────────────────────────────────────

function StatCard({
  label, value, icon, color, sub,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  color: string;
  sub?: string;
}) {
  return (
    <Card className="portal-panel">
      <CardContent className="p-5">
        <div className="flex items-start justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
          <div>
            <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</p>
            <p className={`text-3xl font-bold mt-1 ${color}`}>{value}</p>
            {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
          </div>
          <div className={`p-2.5 rounded-xl ${color.replace("text-", "bg-").replace("-600", "-100").replace("-400", "-900/30")}`}>
            {icon}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Offboarding Checklist Row ─────────────────────────────────────────────────

const CANCEL_CHECKLIST_ITEMS = OFFBOARDING_SYSTEM_ITEMS;

export function OffboardingRow({
  agent,
  onUpdate,
}: {
  agent: {
    userId: number;
    name: string | null;
    email: string | null;
    cancelledAt: Date | null;
    cancelChecklist: unknown;
    uniqueAgentId?: string | null;
    supplierLogins?: { id: number; supplierName: string }[];
  };
  onUpdate: () => unknown | Promise<unknown>;
}) {
  const suppliers = agent.supplierLogins ?? [];
  const [localTicked, setLocalTicked] = useState<string[]>(() => readOffboardingChecklist(agent.cancelChecklist));
  const [expanded, setExpanded] = useState(false);
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const utils = trpc.useUtils();
  useEffect(() => {
    setLocalTicked(readOffboardingChecklist(agent.cancelChecklist));
  }, [agent.userId, agent.cancelChecklist]);

  const updateChecklist = trpc.crm.agentCrm.updateCancelChecklist.useMutation();

  async function toggle(item: string) {
    if (saving.current) return;
    saving.current = true;
    setIsSaving(true);
    const next = toggleOffboardingItem(localTicked, item);
    try {
      await updateChecklist.mutateAsync({ userId: agent.userId, checklist: next, expectedChecklist: localTicked });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Checklist could not be saved. No completion was changed.");
      void onUpdate();
      saving.current = false;
      setIsSaving(false);
      return;
    }
    // Show a tick only after persistence succeeded; never leave a failed save
    // looking complete, or tell staff to resubmit an already-saved change.
    setLocalTicked(next);
    toast.success("Checklist updated");
    try {
      const result = await onUpdate();
      if (result && typeof result === "object" && "isError" in result && result.isError) throw new Error("Refresh failed");
      await utils.crm.agentCrm.get.invalidate({ userId: agent.userId });
    } catch {
      toast.error("Checklist saved, but the list could not refresh. Refresh the page; do not repeat the update.");
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  const { supplierTasks, completed: progress, total } = getOffboardingChecklist(suppliers, localTicked);
  const pct = total === 0 ? 100 : Math.round((progress / total) * 100);

  return (
    <div className="border rounded-xl overflow-hidden">
      {/* Header row */}
      <div
        className="flex items-center gap-4 p-4 cursor-pointer hover:bg-muted/40 transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{agent.name ?? "—"}</span>
            {agent.uniqueAgentId && (
              <Badge variant="outline" className="font-mono text-xs">{agent.uniqueAgentId}</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-0.5">{agent.email}</p>
          {supplierTasks.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {supplierTasks.map(s => (
                <span
                  key={s.key}
                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                    localTicked.includes(s.key)
                      ? "bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400 line-through opacity-60"
                      : "bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-950 dark:border-orange-800 dark:text-orange-400"
                  }`}
                >
                  {s.supplierName}
                  {s.loginIds.length > 1 && ` (${s.loginIds.length} records)`}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className="text-xs text-muted-foreground">Final date</p>
          <p className="text-sm font-medium">{formatDate(agent.cancelledAt)}</p>
        </div>
        <div className="shrink-0 w-32">
          <div className="flex items-center justify-between mb-1 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
            <span className="text-xs text-muted-foreground">{progress}/{total} done</span>
            <span className="text-xs font-medium">{pct}%</span>
          </div>
          <div className="h-1.5 bg-muted rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${pct === 100 ? "bg-emerald-500" : pct >= 50 ? "bg-amber-500" : "bg-red-500"}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
        <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} />
      </div>

      {/* Checklist */}
      {expanded && (
        <div className="border-t bg-muted/20 p-4 space-y-4">
          {/* Per-supplier items */}
          {supplierTasks.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Supplier Logins</p>
              <p className="text-xs text-muted-foreground mb-3">Tick a supplier only once every recorded login for that supplier has been revoked. Multiple records share one supplier-wide confirmation.</p>
              <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
                {supplierTasks.map((task) => (
                  <div key={task.key} className="flex items-center gap-2.5">
                    <Checkbox
                      id={`${agent.userId}-supplier-${task.loginIds[0]}`}
                      checked={localTicked.includes(task.key)}
                      onCheckedChange={() => void toggle(task.key)}
                      disabled={isSaving}
                    />
                    <label
                      htmlFor={`${agent.userId}-supplier-${task.loginIds[0]}`}
                      className={`text-sm cursor-pointer ${localTicked.includes(task.key) ? "line-through text-muted-foreground" : ""}`}
                    >
                      {task.supplierName}
                      {task.loginIds.length > 1 && <span className="block text-xs text-muted-foreground">All {task.loginIds.length} recorded logins</span>}
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Fixed system items */}
          <div>
            {supplierTasks.length > 0 && (
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Systems &amp; Access</p>
            )}
            <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
              {CANCEL_CHECKLIST_ITEMS.map((item) => (
                <div key={item} className="flex items-center gap-2.5">
                  <Checkbox
                    id={`${agent.userId}-${item}`}
                    checked={localTicked.includes(item)}
                    onCheckedChange={() => void toggle(item)}
                    disabled={isSaving}
                  />
                  <label
                    htmlFor={`${agent.userId}-${item}`}
                    className={`text-sm cursor-pointer ${localTicked.includes(item) ? "line-through text-muted-foreground" : ""}`}
                  >
                    {item}
                  </label>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function Memberships() {
  const { data, refetch, isLoading } = trpc.crm.agentCrm.getMembershipsOverview.useQuery(undefined, { refetchOnMount: "always", refetchOnWindowFocus: "always" });
  const { data: newSignUps = [], refetch: refetchSignUps } = trpc.crm.agentCrm.getNewSignUps.useQuery();
  const utils = trpc.useUtils();
  const routeSearch = useSearch();
  const attentionTab = hqAttentionParam(routeSearch, HQ_MEMBERSHIP_ATTENTION) ? "payment_issues" : null;
  const [tab, setTab] = useState<string | null>(attentionTab);
  useEffect(() => { setTab(attentionTab); }, [routeSearch, attentionTab]);

  // Resend team invite state
  const [inviteDialog, setInviteDialog] = useState<{ userId: number; name: string | null; slots: number } | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteEmailError, setInviteEmailError] = useState("");
  const resendInvite = trpc.join.adminResendTeamInvite.useMutation({
    onSuccess: () => {
      toast.success(`Invite sent to ${inviteEmail}`);
      setInviteDialog(null);
      setInviteEmail("");
      setInviteEmailError("");
    },
    onError: (e) => { toast.error(e.message); setInviteEmailError(e.message); },
  });

  // Delete new sign-up state
  const [deleteSignUpTarget, setDeleteSignUpTarget] = useState<{ userId: number; name: string | null } | null>(null);
  const deleteNewSignUp = trpc.crm.agentCrm.deleteNewSignUp.useMutation({
    onSuccess: () => {
      toast.success(`${deleteSignUpTarget?.name ?? "Entry"} removed`);
      setDeleteSignUpTarget(null);
      utils.crm.agentCrm.getNewSignUps.invalidate();
      utils.crm.agentCrm.newSignUpsCount.invalidate();
    },
    onError: (e) => { toast.error(e.message); setDeleteSignUpTarget(null); },
  });

  // Reinstate dialog state
  const [reinstateTarget, setReinstateTarget] = useState<{ userId: number; name: string | null } | null>(null);
  const reinstateAgent = trpc.crm.agentCrm.updateAgentStatus.useMutation({
    onSuccess: () => {
      toast.success(`${reinstateTarget?.name ?? "Agent"} reinstated to Active`);
      setReinstateTarget(null);
      refetch();
    },
    onError: (e) => { toast.error(e.message); setReinstateTarget(null); },
  });

  if (isLoading) {
    return (
      <div className="portal-page min-w-0 p-4 sm:p-6 space-y-5">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="grid md:grid-cols-3 lg:grid-cols-6 gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-28 bg-muted animate-pulse rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const { stats, tierCounts, inNotice, paused, suspended, cancelledPendingOffboarding, checklistItems } = data;
  const activeTab = tab ?? (newSignUps.length > 0 ? "new_signups" : "in_notice");
  const paymentQueueActive = activeTab === "payment_issues";

  return (
    <div className=" p-4 sm:p-6 space-y-6 portal-page min-w-0">
      {/* Header */}
      <div className="portal-page-header">
        <h1 className="text-2xl font-bold text-foreground">Memberships</h1>
        <p className="text-muted-foreground text-sm mt-0.5">
          Overview of all agent memberships, statuses, and offboarding actions
        </p>
      </div>

      {/* Stat Cards */}
      <div className="grid md:grid-cols-3 lg:grid-cols-6 gap-4 grid-cols-1 sm:grid-cols-2 min-w-0 portal-form-grid">
        <StatCard label="Total Agents" value={stats.total} icon={<Users className="h-5 w-5 text-foreground" />} color="text-foreground" />
        <StatCard label="Active" value={stats.active} icon={<CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />} color="text-emerald-600 dark:text-emerald-400" />
        <StatCard label="Paused" value={stats.paused} icon={<PauseCircle className="h-5 w-5 text-amber-600 dark:text-amber-400" />} color="text-amber-600 dark:text-amber-400" />
        <StatCard label="In Notice" value={stats.in_notice} icon={<AlertTriangle className="h-5 w-5 text-orange-600 dark:text-orange-400" />} color="text-orange-600 dark:text-orange-400" />
        <StatCard label="Suspended" value={stats.suspended} icon={<ShieldOff className="h-5 w-5 text-purple-600 dark:text-purple-400" />} color="text-purple-600 dark:text-purple-400" />
        <StatCard label="Cancelled" value={stats.cancelled} icon={<XCircle className="h-5 w-5 text-red-600 dark:text-red-400" />} color="text-red-600 dark:text-red-400" />
      </div>

      <div className={`portal-v2-workspace grid gap-5 ${paymentQueueActive ? "portal-v2-workspace-single" : "xl:grid-cols-[minmax(0,1fr)_16rem]"}`}>
      <section aria-label="Membership working queues" className="portal-v2-main min-w-0">
      {/* Status Panels */}
      <Tabs value={activeTab} onValueChange={setTab} className="space-y-4 min-w-0">
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="payment_issues" className="gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            Payment &amp; Direct Debit Issues
          </TabsTrigger>
          <TabsTrigger value="new_signups" className="gap-1.5">
            <UserPlus className="h-3.5 w-3.5" />
            New Sign-Ups
            {newSignUps.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-400 text-xs font-bold">
                {newSignUps.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="in_notice" className="gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            In Notice
            {inNotice.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400 text-xs font-bold">
                {inNotice.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="paused" className="gap-1.5">
            <PauseCircle className="h-3.5 w-3.5" />
            Paused
            {paused.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 text-xs font-bold">
                {paused.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="suspended" className="gap-1.5">
            <ShieldOff className="h-3.5 w-3.5" />
            Suspended
            {suspended.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 text-xs font-bold">
                {suspended.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="offboarding" className="gap-1.5">
            <XCircle className="h-3.5 w-3.5" />
            Offboarding Required
            {cancelledPendingOffboarding.length > 0 && (
              <span className="ml-1 inline-flex items-center justify-center w-5 h-5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 text-xs font-bold">
                {cancelledPendingOffboarding.length}
              </span>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="payment_issues">
          <MembershipPaymentIssues />
        </TabsContent>

        {/* New Sign-Ups Panel */}
        <TabsContent value="new_signups">
          <Card className="portal-panel">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                <div>
                  <CardTitle className="text-base">New Sign-Ups Awaiting Onboarding</CardTitle>
                  <p className="text-sm text-muted-foreground mt-0.5">
                    Agents who have joined but haven't been fully onboarded yet. Open their CRM profile to begin or continue the onboarding checklist.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => refetchSignUps()}>Refresh</Button>
              </div>
            </CardHeader>
            <CardContent>
              {newSignUps.length === 0 ? (
                <div className="text-center py-10 text-muted-foreground">
                  <UserPlus className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  <p className="text-sm">No new sign-ups awaiting onboarding</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {(newSignUps as any[]).map((agent: any) => {
                    const pct = Math.round((agent.completedSteps / agent.totalSteps) * 100);
                    const tierLabel = agent.membershipTier
                      ? agent.membershipTier.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())
                      : null;
                    const adminStepLabels = [
                      { key: "trainingHubLogin", label: "Training Hub" },
                      { key: "jltEmailSetup", label: "JLT Email" },
                      { key: "idDocsReviewed", label: "ID Docs" },
                      { key: "contractReviewed", label: "Contract" },
                      { key: "portalAccessApproved", label: "Portal Access" },
                      { key: "ddSubscriptionCreated", label: "DD Setup" },
                    ];
                    const agentSelfLabels = [
                      { key: "personalDetails", label: "Personal Details" },
                      { key: "bankDetails", label: "Bank Details" },
                      { key: "idDocs", label: "ID Docs" },
                      { key: "emergencyContact", label: "Emergency Contact" },
                      { key: "paymentDay", label: "Payment Day" },
                      { key: "jltEmail", label: "JLT Email Pref" },
                    ];
                    const selfOnboarding = agent.agentSelfOnboarding ?? {};
                    const selfPct = agent.agentSelfTotalSteps > 0
                      ? Math.round((agent.agentSelfCompletedCount / agent.agentSelfTotalSteps) * 100)
                      : 0;
                    return (
                      <div key={agent.userId} className="p-4 rounded-xl border bg-card hover:bg-muted/40 transition-colors portal-panel">
                        {/* Header row */}
                        <div className="flex items-start justify-between gap-4 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap portal-filters">
                              <span className="font-semibold text-sm">{agent.name ?? "—"}</span>
                              {agent.uniqueAgentId && (
                                <Badge variant="outline" className="font-mono text-xs">{agent.uniqueAgentId}</Badge>
                              )}
                              {tierLabel && (
                                <Badge variant="secondary" className="text-xs">{tierLabel}</Badge>
                              )}
                              <span className="text-xs text-muted-foreground">{agent.email}</span>
                            </div>
                            {agent.jltEmailPreference && (
                              <div className="mt-1 flex items-center gap-1.5">
                                <Mail size={11} className="text-muted-foreground shrink-0" />
                                <span className="text-xs text-muted-foreground">Requested JLT email:</span>
                                <span className="text-xs font-semibold font-mono text-foreground">{agent.jltEmailPreference}</span>
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Link href={`/crm/agents?agent=${agent.userId}&tab=onboarding`}>
                              <Button size="sm" variant="outline" className="gap-1.5">
                                Open Checklist <ArrowRight className="h-3.5 w-3.5" />
                              </Button>
                            </Link>
                            {(agent.membershipType === "duo" || agent.membershipType === "trio") && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="gap-1.5 text-[#25736F] hover:bg-[#D9EFEC]/10 border-[#D9EFEC]/50"
                                onClick={() => setInviteDialog({
                                  userId: agent.userId,
                                  name: agent.name,
                                  slots: agent.membershipType === "duo" ? 1 : 2,
                                })}
                              >
                                <UserPlus className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Send Invite</span>
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className="gap-1.5 text-destructive hover:bg-destructive/10 border-destructive/30"
                              onClick={() => setDeleteSignUpTarget({ userId: agent.userId, name: agent.name })}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        {/* Two-column progress section */}
                        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0 portal-form-grid">
                          {/* Agent self-onboarding */}
                          <div className="rounded-lg border bg-muted/30 p-3">
                            <div className="flex items-center justify-between mb-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Agent Portal Setup</span>
                              {agent.agentSelfComplete ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                  <CheckCircle2 size={10} /> Complete
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                  <Clock size={10} /> {agent.agentSelfCompletedCount}/{agent.agentSelfTotalSteps} done
                                </span>
                              )}
                            </div>
                            <Progress value={selfPct} className="h-1.5 mb-2" />
                            <div className="flex flex-wrap gap-1">
                              {agentSelfLabels.map(({ key, label }) => (
                                <span
                                  key={key}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                    selfOnboarding[key]
                                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                                      : "bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-900/20 dark:text-amber-400"
                                  }`}
                                >
                                  {selfOnboarding[key] ? <CheckCircle2 size={9} /> : <Clock size={9} />}
                                  {label}
                                </span>
                              ))}
                            </div>
                          </div>

                          {/* Admin checklist */}
                          <div className="rounded-lg border bg-muted/30 p-3">
                            <div className="flex items-center justify-between mb-2 portal-action-row flex-wrap max-sm:flex-col max-sm:items-stretch">
                              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Admin Checklist</span>
                              <span className="text-[10px] text-muted-foreground">{agent.completedSteps}/{agent.totalSteps} done</span>
                            </div>
                            <Progress value={pct} className="h-1.5 mb-2" />
                            <div className="flex flex-wrap gap-1">
                              {adminStepLabels.map(({ key, label }) => (
                                <span
                                  key={key}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                    agent[key]
                                      ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400"
                                      : "bg-muted text-muted-foreground"
                                  }`}
                                >
                                  {agent[key] ? <CheckCircle2 size={9} /> : <Clock size={9} />}
                                  {label}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* In Notice Panel */}
        <TabsContent value="in_notice">
          <Card className="portal-panel">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Agents In Notice</CardTitle>
              <p className="text-sm text-muted-foreground">
                These agents have given notice. Their direct debit should be cancelled on their final date.
              </p>
            </CardHeader>
            <CardContent className="p-0">
              {inNotice.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <AlertTriangle className="h-8 w-8 mx-auto mb-2 opacity-20" />
                  <p className="text-sm">No agents currently in notice</p>
                </div>
              ) : (
                <div className="portal-table-scroll"><Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agent</TableHead>
                      <TableHead>Agent ID</TableHead>
                      <TableHead>Tier</TableHead>
                      <TableHead>Final Date</TableHead>
                      <TableHead>Time Remaining</TableHead>
                      <TableHead className="w-16"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {inNotice.map((agent) => {
                      const days = daysUntil(agent.noticeEndsAt);
                      return (
                        <TableRow key={agent.userId}>
                          <TableCell>
                            <div className="font-medium text-sm">{agent.name ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">{agent.email}</div>
                          </TableCell>
                          <TableCell>
                            {agent.uniqueAgentId
                              ? <Badge variant="outline" className="font-mono text-xs">{agent.uniqueAgentId}</Badge>
                              : <span className="text-muted-foreground text-xs">—</span>}
                          </TableCell>
                          <TableCell>
                            {agent.membershipTier
                              ? <Badge variant="secondary" className="text-xs">{agent.membershipTier}</Badge>
                              : <span className="text-muted-foreground text-xs">—</span>}
                          </TableCell>
                          <TableCell className="text-sm font-medium">
                            {formatDate(agent.noticeEndsAt)}
                          </TableCell>
                          <TableCell>
                            <DaysChip days={days} />
                          </TableCell>
                          <TableCell>
                            <Link href="/crm/agents">
                              <Button size="sm" variant="ghost" className="text-xs">View</Button>
                            </Link>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table></div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Paused Panel */}
        <TabsContent value="paused">
          <Card className="portal-panel">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Paused Agents</CardTitle>
              <p className="text-sm text-muted-foreground">
                Direct debits are paused for these agents. Reinstate when their pause period ends.
              </p>
            </CardHeader>
            <CardContent className="p-0">
              {paused.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <PauseCircle className="h-8 w-8 mx-auto mb-2 opacity-20" />
                  <p className="text-sm">No agents currently paused</p>
                </div>
              ) : (
                <div className="portal-table-scroll"><Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agent</TableHead>
                      <TableHead>Agent ID</TableHead>
                      <TableHead>Tier</TableHead>
                      <TableHead>Pause Ends</TableHead>
                      <TableHead>Time Remaining</TableHead>
                      <TableHead className="w-32"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paused.map((agent) => {
                      const days = daysUntil(agent.pauseEndsAt);
                      return (
                        <TableRow key={agent.userId}>
                          <TableCell>
                            <div className="font-medium text-sm">{agent.name ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">{agent.email}</div>
                          </TableCell>
                          <TableCell>
                            {agent.uniqueAgentId
                              ? <Badge variant="outline" className="font-mono text-xs">{agent.uniqueAgentId}</Badge>
                              : <span className="text-muted-foreground text-xs">—</span>}
                          </TableCell>
                          <TableCell>
                            {agent.membershipTier
                              ? <Badge variant="secondary" className="text-xs">{agent.membershipTier}</Badge>
                              : <span className="text-muted-foreground text-xs">—</span>}
                          </TableCell>
                          <TableCell className="text-sm font-medium">
                            {formatDate(agent.pauseEndsAt)}
                          </TableCell>
                          <TableCell>
                            <DaysChip days={days} />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-xs gap-1 text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-800 dark:hover:bg-emerald-950"
                                onClick={() => setReinstateTarget({ userId: agent.userId, name: agent.name })}
                              >
                                <RotateCcw className="h-3 w-3" /> Reinstate
                              </Button>
                              <Link href="/crm/agents">
                                <Button size="sm" variant="ghost" className="text-xs">View</Button>
                              </Link>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table></div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Suspended Panel */}
        <TabsContent value="suspended">
          <Card className="portal-panel">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Suspended Agents</CardTitle>
              <p className="text-sm text-muted-foreground">
                These agents have had their portal access blocked. They see a suspension message directing them to memberships@thejltgroup.co.uk.
              </p>
            </CardHeader>
            <CardContent className="p-0">
              {suspended.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <ShieldOff className="h-8 w-8 mx-auto mb-2 opacity-20" />
                  <p className="text-sm">No agents currently suspended</p>
                </div>
              ) : (
                <div className="portal-table-scroll"><Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Agent</TableHead>
                      <TableHead>Agent ID</TableHead>
                      <TableHead>Tier</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead>Suspended Since</TableHead>
                      <TableHead className="w-32"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {suspended.map((agent) => (
                      <TableRow key={agent.userId}>
                        <TableCell>
                          <div className="font-medium text-sm">{agent.name ?? "—"}</div>
                          <div className="text-xs text-muted-foreground">{agent.email}</div>
                        </TableCell>
                        <TableCell>
                          {agent.uniqueAgentId
                            ? <Badge variant="outline" className="font-mono text-xs">{agent.uniqueAgentId}</Badge>
                            : <span className="text-muted-foreground text-xs">—</span>}
                        </TableCell>
                        <TableCell>
                          {agent.membershipTier
                            ? <Badge variant="secondary" className="text-xs">{agent.membershipTier}</Badge>
                            : <span className="text-muted-foreground text-xs">—</span>}
                        </TableCell>
                        <TableCell>
                          {(agent as any).suspensionReason === 'non_payment'
                            ? <Badge variant="outline" className="text-xs border-red-300 text-red-700 bg-red-50 dark:border-red-800 dark:text-red-400 dark:bg-red-950/30">Non-Payment</Badge>
                            : <span className="text-xs text-muted-foreground">{(agent as any).suspensionReason ?? 'Manual'}</span>}
                        </TableCell>
                        <TableCell className="text-sm">
                          {formatDate(agent.suspendedAt)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-xs gap-1 text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-800 dark:hover:bg-emerald-950"
                              onClick={() => setReinstateTarget({ userId: agent.userId, name: agent.name })}
                            >
                              <RotateCcw className="h-3 w-3" /> Reinstate
                            </Button>
                            <Link href="/crm/agents">
                              <Button size="sm" variant="ghost" className="text-xs">View</Button>
                            </Link>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table></div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Offboarding Panel */}
        <TabsContent value="offboarding">
          <Card className="portal-panel">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Offboarding Required</CardTitle>
              <p className="text-sm text-muted-foreground">
                These cancelled agents still have outstanding offboarding tasks. Tick each item as it is completed.
                Once all items are ticked, the agent will be removed from this list.
              </p>
            </CardHeader>
            <CardContent>
              {cancelledPendingOffboarding.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <CheckCircle2 className="h-8 w-8 mx-auto mb-2 opacity-20 text-emerald-500" />
                  <p className="text-sm font-medium">All offboarding complete</p>
                  <p className="text-xs mt-1">No cancelled agents with outstanding tasks</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {cancelledPendingOffboarding.map((agent) => (
                    <OffboardingRow
                      key={agent.userId}
                      agent={agent as any}
                      onUpdate={() => refetch()}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      </section>
      <aside aria-label="Active membership mix" className={paymentQueueActive ? "min-w-0" : "portal-v2-rail min-w-0"}>
      {/* Tier Breakdown */}
      {Object.keys(tierCounts).length > 0 && (
        <Card className={paymentQueueActive ? "portal-panel gap-3 py-4" : "portal-panel"}>
          <CardHeader className={paymentQueueActive ? "pb-0 px-4" : "pb-3"}>
            <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wide">Active Agents by Membership Tier</CardTitle>
          </CardHeader>
          <CardContent className={paymentQueueActive ? "px-4" : undefined}>
            <div className="flex flex-wrap gap-3 portal-filters">
              {Object.entries(tierCounts)
                .sort(([, a], [, b]) => b - a)
                .map(([tier, count]) => (
                  <div key={tier} className="flex items-center gap-2 px-3 py-2 bg-muted/50 rounded-lg">
                    <Badge variant="secondary" className="text-xs">{tier}</Badge>
                    <span className="text-sm font-semibold">{count}</span>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>
      )}

      </aside>
      </div>

      {/* Team Invite Dialog */}
      <AlertDialog open={!!inviteDialog} onOpenChange={(o) => { if (!o) { setInviteDialog(null); setInviteEmail(""); setInviteEmailError(""); } }}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <AlertDialogHeader>
            <AlertDialogTitle>Send Team Member Invite</AlertDialogTitle>
            <AlertDialogDescription>
              Send a sign-up invite to a team member for <strong>{inviteDialog?.name ?? "this agent"}</strong>.
              They will receive an email with a link to sign their contract and create their account — no payment required.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-1 py-2">
            <label className="text-sm font-medium text-foreground block mb-1.5">Team member email address</label>
            <input
              type="email"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
              placeholder="teamember@example.com"
              value={inviteEmail}
              onChange={(e) => { setInviteEmail(e.target.value); setInviteEmailError(""); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && inviteDialog && inviteEmail) {
                  resendInvite.mutate({ userId: inviteDialog.userId, invitedEmail: inviteEmail, origin: window.location.origin });
                }
              }}
            />
            {inviteEmailError && <p className="text-destructive text-xs mt-1">{inviteEmailError}</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[#D9EFEC] text-[#414141] hover:bg-[#D9EFEC]/80"
              onClick={() => inviteDialog && inviteEmail && resendInvite.mutate({ userId: inviteDialog.userId, invitedEmail: inviteEmail, origin: window.location.origin })}
              disabled={resendInvite.isPending || !inviteEmail}
            >
              {resendInvite.isPending ? "Sending…" : "Send Invite"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete New Sign-Up Confirmation Dialog */}
      <AlertDialog open={!!deleteSignUpTarget} onOpenChange={(o) => { if (!o) setDeleteSignUpTarget(null); }}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <AlertDialogHeader>
            <AlertDialogTitle>Remove sign-up entry?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete <strong>{deleteSignUpTarget?.name ?? "this entry"}</strong> and all associated onboarding data. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteSignUpTarget && deleteNewSignUp.mutate({ userId: deleteSignUpTarget.userId })}
              disabled={deleteNewSignUp.isPending}
            >
              {deleteNewSignUp.isPending ? "Removing\u2026" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Reinstate Confirmation Dialog */}
      <AlertDialog open={!!reinstateTarget} onOpenChange={(open) => { if (!open) setReinstateTarget(null); }}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto min-w-0">
          <AlertDialogHeader>
            <AlertDialogTitle>Reinstate Agent</AlertDialogTitle>
            <AlertDialogDescription>
              Set <strong>{reinstateTarget?.name ?? "this agent"}</strong> back to <strong>Active</strong> status?
              Their portal access will be restored immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={() => {
                if (reinstateTarget) {
                  reinstateAgent.mutate({ userId: reinstateTarget.userId, newStatus: "active" });
                }
              }}
              disabled={reinstateAgent.isPending}
            >
              {reinstateAgent.isPending ? "Reinstating..." : "Confirm Reinstate"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
