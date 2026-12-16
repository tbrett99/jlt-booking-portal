import { useState, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import GoCardlessIncomeReport from "./GoCardlessIncomeReport";
import FinancialsIncomeCard from "./FinancialsIncomeCard";
import { PtsFileIncome } from "@/components/management-hq/portal-first/PtsFileIncome";
import StaffWorkloadReport from "@/components/StaffWorkloadReport";
import { useAuth } from "@/_core/hooks/useAuth";
import { initialSuperAdminView } from "@/lib/super-admin-view";
import { Link, useLocation } from "wouter";
import {
  ChevronLeft, ChevronRight, TrendingUp, TrendingDown,
  Users, CreditCard, BookOpen, PoundSterling, UserPlus, Mail,
  AlertCircle, CheckCircle2, Clock, ArrowRight, Activity, FileEdit, RotateCcw,
  Timer, X, BarChart2, Calendar, Target, Percent, Download, Tag, Plus, Trash2, Pencil, MessageSquare, CheckSquare,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogClose,
} from "@/components/ui/dialog";
import {
  LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getMondayOfWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}
function formatWeekLabel(monday: Date): string {
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  return `${monday.toLocaleDateString("en-GB", opts)} – ${sunday.toLocaleDateString("en-GB", opts)}`;
}
function getFirstOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0);
}
function formatMonthLabel(d: Date): string {
  return d.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}
function toISODate(d: Date): string {
  // Use local year/month/day — toISOString() converts to UTC which shifts the date in BST (UTC+1)
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function fmt(n: number | undefined | null): string {
  if (n == null) return "—";
  return n.toLocaleString("en-GB");
}
function fmtGbp(n: number | undefined | null): string {
  if (n == null) return "—";
  return `£${n.toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}
/** Recorded finance keeps pennies and never presents an unknown as £0. */
function fmtRecordedGbp(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return "Unavailable";
  return `£${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function recordedComparison(current: number | null, prev: number | null) {
  return current == null || prev == null ? undefined : { current, prev };
}
function RecordedFinanceNote({ metadata }: { metadata: { excludedNonGbpPaymentCount: number | null; partial?: boolean; to?: string | null } }) {
  return <p className="text-xs text-muted-foreground">
    Recorded GBP only · local history not verified complete or bank-reconciled.
    {metadata.excludedNonGbpPaymentCount == null ? " Foreign-payment exclusions unavailable." : ` ${metadata.excludedNonGbpPaymentCount} non-GBP payment${metadata.excludedNonGbpPaymentCount === 1 ? "" : "s"} excluded (no FX).`}
    {metadata.partial && ` Period to date${metadata.to ? ` through ${new Date(metadata.to).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} UK` : ""}; recorded-finance changes use matched elapsed time.`}
  </p>;
}
function fmtPct(n: number | undefined | null): string {
  if (n == null) return "—";
  return `${n.toFixed(1)}%`;
}
function wow(current: number, prev: number) {
  if (prev === 0) return { pct: 0, dir: "flat" as const };
  const pct = Math.round(((current - prev) / prev) * 100);
  const dir = pct > 0 ? "up" as const : pct < 0 ? "down" as const : "flat" as const;
  return { pct: Math.abs(pct), dir };
}

// ─── Sub-components ───────────────────────────────────────────────────────────
function WoWBadge({ current, prev, invert = false, label = "WoW" }: { current: number; prev: number; invert?: boolean; label?: string }) {
  const { pct, dir } = wow(current, prev);
  if (dir === "flat") return <span className="text-xs text-muted-foreground">—</span>;
  const isGood = invert ? dir === "down" : dir === "up";
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${isGood ? "text-emerald-600" : "text-rose-600"}`}>
      {dir === "up" ? <TrendingUp size={12} /> : <TrendingDown size={12} />}
      {pct}% {label}
    </span>
  );
}

function StatCard({
  title, value, sub, icon: Icon, wow: wowProps, wowLabel, accent, link, onClick,
}: {
  title: string;
  value: string | number;
  sub?: React.ReactNode;
  icon?: React.ElementType;
  wow?: { current: number; prev: number; invert?: boolean };
  wowLabel?: string;
  accent?: "green" | "red" | "amber" | "blue" | "purple";
  link?: string;
  onClick?: () => void;
}) {
  const accentClasses: Record<string, string> = {
    green: "border-l-emerald-500",
    red: "border-l-rose-500",
    amber: "border-l-amber-500",
    blue: "border-l-blue-500",
    purple: "border-l-purple-500",
  };
  const content = (
    <Card className={`portal-panel min-w-0 border-l-4 ${accent ? accentClasses[accent] : "border-l-transparent"} hover:shadow-md transition-shadow ${onClick || link ? "cursor-pointer" : ""}`}>
      <CardContent className="pt-4 pb-3">
        <div className="flex items-start justify-between gap-2 max-sm:flex-col max-sm:items-start">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide truncate">{title}</p>
            <p className="text-2xl font-bold mt-1 text-foreground">{value}</p>
            {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
            {wowProps && (
              <div className="mt-1">
                <WoWBadge current={wowProps.current} prev={wowProps.prev} invert={wowProps.invert} label={wowLabel} />
              </div>
            )}
          </div>
          {Icon && (
            <div className="shrink-0 w-9 h-9 rounded-lg bg-muted flex items-center justify-center">
              <Icon size={18} className="text-muted-foreground" />
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
  if (onClick) return <button className="text-left w-full" onClick={onClick}>{content}</button>;
  if (link) return <Link href={link}>{content}</Link>;
  return content;
}

function SectionHeader({ title, icon: Icon }: { title: string; icon: React.ElementType }) {
  return (
    <div className="flex items-center gap-2 mb-4">
      <div className="w-8 h-8 rounded-lg bg-[#E6F4F1]/20 flex items-center justify-center">
        <Icon size={16} className="text-[#1a8a78]" />
      </div>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6">
      {[1, 2, 3].map((i) => (
        <div key={i} className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((j) => (
            <Skeleton key={j} className="h-24 rounded-xl" />
          ))}
        </div>
      ))}
    </div>
  );
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

function DepartureReasonInsights({ rangeStart, rangeEnd, title }: { rangeStart: string; rangeEnd: string; title: string }) {
  const { data, isLoading, error } = trpc.superAdmin.departureReasons.useQuery(
    { rangeStart, rangeEnd },
    { staleTime: 60_000 },
  );
  if (isLoading) return <Skeleton className="h-64 rounded-xl" />;
  if (error) return <Card className="portal-panel min-w-0 border-rose-200 bg-rose-50"><CardContent className="pt-4 text-sm text-rose-700">Departure insights could not be loaded. Please retry.</CardContent></Card>;
  if (!data) return null;
  const maxCount = Math.max(1, ...data.reasonBreakdown.map((item) => item.count));
  return (
    <Card className="portal-panel min-w-0">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
          <div>
            <CardTitle className="flex items-center gap-2 text-base"><TrendingDown size={17} className="text-rose-600" />Departure reasons</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">{title}. Reasons are captured when an agent is moved to In Notice.</p>
          </div>
          <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center"><Badge variant="secondary">{data.records.length} notice{data.records.length === 1 ? "" : "s"} recorded</Badge><Badge variant="outline">{data.structuredCount}/{data.records.length} structured</Badge></div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {data.records.length === 0 ? <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">No agents were moved to In Notice in this period.</div> : <>
          <div className="min-w-0 grid gap-5 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)]">
            <div className="rounded-xl border bg-muted/20 p-4">
              <p className="mb-3 text-sm font-semibold">Reason trends</p>
              <div className="space-y-3">
                {data.reasonBreakdown.map((reason) => <div key={reason.reasonKey}>
                  <div className="mb-1 flex items-center justify-between gap-3 text-xs max-sm:flex-col max-sm:items-start"><span className="truncate font-medium">{reason.label}</span><span className="font-bold">{reason.count}</span></div>
                  <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-rose-400" style={{ width: `${Math.round((reason.count / maxCount) * 100)}%` }} /></div>
                </div>)}
              </div>
            </div>
            <div className="portal-table-scroll overflow-x-auto rounded-xl border">
              <div className="portal-table-scroll min-w-0"><Table>
                <TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Reason(s)</TableHead><TableHead>Final date</TableHead><TableHead>Details</TableHead></TableRow></TableHeader>
                <TableBody>{data.records.map((record) => <TableRow key={record.id}>
                  <TableCell><div className="font-medium">{record.agentName ?? "Unknown agent"}</div><div className="text-xs text-muted-foreground">{new Date(record.recordedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</div></TableCell>
                  <TableCell><div className="flex max-w-64 flex-wrap gap-1">{record.reasonLabels.length ? record.reasonLabels.map((reason) => <Badge key={reason} variant="secondary" className="whitespace-normal text-left text-[10px]">{reason}</Badge>) : <span className="text-xs text-muted-foreground">Not recorded</span>}</div></TableCell>
                  <TableCell className="whitespace-nowrap text-sm">{record.noticeEndsAt ? new Date(record.noticeEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}</TableCell>
                  <TableCell className="min-w-48 max-w-xs whitespace-pre-wrap text-xs text-muted-foreground">{record.departureDetails || record.notes || "—"}</TableCell>
                </TableRow>)}</TableBody>
              </Table></div>
            </div>
          </div>
          {data.structuredCount < data.records.length && <p className="text-xs text-muted-foreground">Older notice records without a selected reason remain visible as “Not recorded”; the Portal does not infer a reason retrospectively.</p>}
        </>}
      </CardContent>
    </Card>
  );
}

// ─── Stage label maps ─────────────────────────────────────────────────────────
const STAGE_LABELS: Record<string, string> = {
  "New Booking": "New Booking",
  "Added to PTS": "Added to PTS",
  "Creating own PTS file": "Creating PTS File",
  "Holding Accounts": "Holding Accounts",
  "Commission Claimable": "Commission Claimable",
  "Commission Claimed": "Commission Claimed",
  "Cancelled": "Cancelled",
  "Urgent": "Urgent",
  "Query": "Query",
};
const RECRUITMENT_STAGE_LABELS: Record<string, string> = {
  new_enquiry: "New Enquiry",
  application_received: "Application Received",
  ar_approved: "AR Approved",
  discovery_call_booked: "Discovery Call Booked",
  rebook_required: "Rebook Required",
  did_not_turn_up: "Did Not Turn Up",
  discovery_call_complete: "Call Complete",
  onboarding_approved: "Onboarding Approved",
  onboarding_declined: "Onboarding Declined",
  won: "Won",
  waitlisted: "Waitlisted",
};

// ─── Drill-down Dialog ────────────────────────────────────────────────────────
type DrillDownType = "signups" | "cancellations" | "ddPayments" | "subscriptions"
  | "refunds" | "reimbursements" | "amendments" | "flightTicketing" | null;

function DrillDownDialog({
  type, weekStart, onClose,
}: {
  type: DrillDownType;
  weekStart: string;
  onClose: () => void;
}) {
  const signupsQ = trpc.superAdmin.drillDownSignups.useQuery({ weekStart }, { enabled: type === "signups" });
  const cancellationsQ = trpc.superAdmin.drillDownCancellations.useQuery({ weekStart }, { enabled: type === "cancellations" });
  const ddPaymentsQ = trpc.superAdmin.drillDownDdPayments.useQuery({ weekStart }, { enabled: type === "ddPayments" });
  const subscriptionsQ = trpc.superAdmin.drillDownSubscriptions.useQuery({}, { enabled: type === "subscriptions" });
  const refundsQ = trpc.superAdmin.drillDownRefunds.useQuery({}, { enabled: type === "refunds" });
  const reimbursementsQ = trpc.superAdmin.drillDownReimbursements.useQuery({}, { enabled: type === "reimbursements" });
  const amendmentsQ = trpc.superAdmin.drillDownAmendments.useQuery({}, { enabled: type === "amendments" });
  const flightQ = trpc.superAdmin.drillDownFlightTicketing.useQuery({}, { enabled: type === "flightTicketing" });

  const titles: Record<NonNullable<DrillDownType>, string> = {
    signups: "New Sign-Ups This Week",
    cancellations: "Cancellations / Notices This Week",
    ddPayments: "DD Payments This Week",
    subscriptions: "All Active Subscriptions",
    refunds: "Open Refunds",
    reimbursements: "Pending & Scheduled Reimbursements",
    amendments: "Open Amendments",
    flightTicketing: "Pending Flight Ticketing Requests",
  };

  const isLoading = type === "signups" ? signupsQ.isLoading
    : type === "cancellations" ? cancellationsQ.isLoading
    : type === "ddPayments" ? ddPaymentsQ.isLoading
    : type === "subscriptions" ? subscriptionsQ.isLoading
    : type === "refunds" ? refundsQ.isLoading
    : type === "reimbursements" ? reimbursementsQ.isLoading
    : type === "amendments" ? amendmentsQ.isLoading
    : type === "flightTicketing" ? flightQ.isLoading
    : false;

  return (
    <Dialog open={!!type} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between max-sm:flex-col max-sm:items-start">
            {type ? titles[type] : ""}
            <DialogClose asChild>
              <Button variant="ghost" size="icon" className="h-7 w-7"><X size={14} /></Button>
            </DialogClose>
          </DialogTitle>
        </DialogHeader>

        {isLoading && <Skeleton className="h-40" />}

        {/* Sign-ups */}
        {type === "signups" && !signupsQ.isLoading && (
          signupsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No sign-ups this week.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Joined</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {signupsQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.name}</TableCell>
                  <TableCell>{r.email}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.changedAt ? new Date(r.changedAt).toLocaleString("en-GB") : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Cancellations */}
        {type === "cancellations" && !cancellationsQ.isLoading && (
          cancellationsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No cancellations this week.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Name</TableHead><TableHead>Email</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {cancellationsQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.name}</TableCell>
                  <TableCell>{r.email}</TableCell>
                  <TableCell><Badge variant="destructive" className="capitalize">{r.toStatus?.replace("_", " ")}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.createdAt ? new Date(r.createdAt).toLocaleString("en-GB") : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* DD Payments */}
        {type === "ddPayments" && !ddPaymentsQ.isLoading && (
          ddPaymentsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No DD payments this week.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Agent</TableHead><TableHead>Event</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Date</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {ddPaymentsQ.data?.map((r: any, i: number) => (
                <TableRow key={i}>
                  <TableCell className="font-medium">{r.agentName ?? "—"}</TableCell>
                  <TableCell>
                    <Badge variant={r.eventType === "payments_failed" ? "destructive" : "secondary"} className="capitalize text-xs">
                      {r.eventType?.replace("payments_", "").replace("_", " ")}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right font-medium">{r.amount ? fmtGbp(Math.round(r.amount / 100)) : "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.occurredAt ? new Date(r.occurredAt).toLocaleString("en-GB") : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Subscriptions */}
        {type === "subscriptions" && !subscriptionsQ.isLoading && (
          subscriptionsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No active subscriptions found.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Agent</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Amount/mo</TableHead><TableHead>Since</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {subscriptionsQ.data?.map((r: any, i: number) => (
                <TableRow key={i}>
                  <TableCell className="font-medium">{r.agentName ?? "—"}</TableCell>
                  <TableCell>
                    <Badge variant={r.status === "active" ? "default" : "secondary"} className="capitalize">{r.status}</Badge>
                  </TableCell>
                  <TableCell className="text-right">{r.amount ? fmtGbp(Math.round(r.amount / 100)) : "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-GB") : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Open Refunds */}
        {type === "refunds" && !refundsQ.isLoading && (
          refundsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No open refunds.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Client</TableHead><TableHead>Agent</TableHead><TableHead>Stage</TableHead>
              <TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Days Open</TableHead><TableHead>Assigned To</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {refundsQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium text-sm">{r.clientName ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{r.ptsRef ?? "—"}</div>
                  </TableCell>
                  <TableCell className="text-sm">{r.agentName}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">{r.pipelineStage}</Badge>
                  </TableCell>
                  <TableCell className="text-right text-sm">{r.amountToClient ? fmtGbp(r.amountToClient) : "—"}</TableCell>
                  <TableCell className="text-right">
                    <span className={`font-semibold text-sm ${r.daysOpen > 14 ? "text-rose-600" : r.daysOpen > 7 ? "text-amber-600" : "text-emerald-600"}`}>
                      {r.daysOpen}d
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.assignedAdminName ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Pending Reimbursements */}
        {type === "reimbursements" && !reimbursementsQ.isLoading && (
          reimbursementsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No pending reimbursements.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Client</TableHead><TableHead>Agent</TableHead><TableHead>Supplier</TableHead>
              <TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead>
              <TableHead className="text-right">Days Open</TableHead><TableHead>Assigned To</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {reimbursementsQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium text-sm">{r.clientName ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{r.ptsRef ?? "—"}</div>
                  </TableCell>
                  <TableCell className="text-sm">{r.agentName}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{r.supplierName ?? "—"}</TableCell>
                  <TableCell className="text-right font-medium text-sm">{fmtGbp(r.amount)}</TableCell>
                  <TableCell>
                    <Badge variant={r.status === "scheduled" ? "default" : "secondary"} className="capitalize text-xs">{r.status}</Badge>
                    {r.isLate && <Badge variant="destructive" className="ml-1 text-xs">Late</Badge>}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className={`font-semibold text-sm ${r.daysOpen > 14 ? "text-rose-600" : r.daysOpen > 7 ? "text-amber-600" : "text-emerald-600"}`}>
                      {r.daysOpen}d
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.assignedAdminName ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Open Amendments */}
        {type === "amendments" && !amendmentsQ.isLoading && (
          amendmentsQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No open amendments.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Client</TableHead><TableHead>Agent</TableHead><TableHead>Stage</TableHead>
              <TableHead className="text-right">Days Open</TableHead><TableHead>Assigned To</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {amendmentsQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium text-sm">{r.clientName ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{r.ptsRef ?? "—"}</div>
                  </TableCell>
                  <TableCell className="text-sm">{r.agentName}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">{r.pipelineStage}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <span className={`font-semibold text-sm ${r.daysOpen > 7 ? "text-rose-600" : r.daysOpen > 3 ? "text-amber-600" : "text-emerald-600"}`}>
                      {r.daysOpen}d
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{r.assignedAdminName ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}

        {/* Flight Ticketing */}
        {type === "flightTicketing" && !flightQ.isLoading && (
          flightQ.data?.length === 0 ? <p className="text-sm text-muted-foreground py-4">No pending flight requests.</p> :
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader><TableRow>
              <TableHead>Client</TableHead><TableHead>Agent</TableHead><TableHead>Supplier</TableHead>
              <TableHead>Departure</TableHead><TableHead>Deadline</TableHead>
              <TableHead className="text-right">Days to Deadline</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {flightQ.data?.map((r: any) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="font-medium text-sm">{r.clientName ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{r.ptsRef ?? "—"}</div>
                  </TableCell>
                  <TableCell className="text-sm">{r.agentName}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">{r.supplier ?? "—"}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.departureDate ? new Date(r.departureDate).toLocaleDateString("en-GB") : "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.ticketingDeadline ? new Date(r.ticketingDeadline).toLocaleDateString("en-GB") : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className={`font-semibold text-sm ${r.daysToDeadline < 0 ? "text-rose-600" : r.daysToDeadline <= 3 ? "text-amber-600" : "text-emerald-600"}`}>
                      {r.daysToDeadline < 0 ? `${Math.abs(r.daysToDeadline)}d overdue` : `${r.daysToDeadline}d`}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ─── Commission Margin Tab ────────────────────────────────────────────────────
function CommissionMarginTab() {
  const [, navigate] = useLocation();
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [sortBy, setSortBy] = useState<"valueAtRisk" | "margin" | "claims" | "flag">("valueAtRisk");
  const [search, setSearch] = useState("");

  const { data, isLoading } = trpc.superAdmin.agentMarginReport.useQuery(
    { minBookings: 1, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined },
    { staleTime: 60_000 }
  );

  const sorted = useMemo(() => {
    if (!data?.agents) return [];
    let agents = data.agents.filter((a) =>
      search === "" || a.agentName.toLowerCase().includes(search.toLowerCase())
    );
    if (sortBy === "margin") agents = [...agents].sort((a, b) => (a.avgMarginPct ?? 999) - (b.avgMarginPct ?? 999));
    else if (sortBy === "claims") agents = [...agents].sort((a, b) => ((b as any).totalBookingsCount ?? 0) - ((a as any).totalBookingsCount ?? 0));
    else if (sortBy === "valueAtRisk") agents = [...agents].sort((a, b) => (b.valueAtRisk ?? 0) - (a.valueAtRisk ?? 0));
    else agents = [...agents].sort((a, b) => {
      const order = { red: 0, amber: 1, green: 2 };
      return order[a.flag as keyof typeof order] - order[b.flag as keyof typeof order];
    });
    return agents;
  }, [data, sortBy, search]);

  if (isLoading) return <LoadingSkeleton />;
  if (!data) return null;

  const flagColors = { red: "bg-rose-100 text-rose-700 border-rose-200", amber: "bg-amber-100 text-amber-700 border-amber-200", green: "bg-emerald-100 text-emerald-700 border-emerald-200" };
  const trendIcon = (dir: string) => dir === "up" ? <TrendingUp size={14} className="text-emerald-600" /> : dir === "down" ? <TrendingDown size={14} className="text-rose-600" /> : <span className="text-xs text-muted-foreground">→</span>;

  return (
    <div className="space-y-6">
      <SectionHeader title="Commission Margin by Agent" icon={Percent} />

      {/* Date range filter */}
      <Card className="portal-panel min-w-0">
        <CardContent className="pt-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">From</label>
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
                className="text-sm border rounded-md px-3 py-1.5 bg-background h-8 focus:outline-none focus:ring-1 focus:ring-ring" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1">To</label>
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
                className="text-sm border rounded-md px-3 py-1.5 bg-background h-8 focus:outline-none focus:ring-1 focus:ring-ring" />
            </div>
            {(dateFrom || dateTo) && (
              <Button variant="outline" size="sm" onClick={() => { setDateFrom(""); setDateTo(""); }}>
                Clear filter
              </Button>
            )}
            {(dateFrom || dateTo) && (
              <span className="text-xs text-muted-foreground self-end pb-1.5">
                Showing bookings registered {dateFrom ? `from ${dateFrom}` : ""}{dateTo ? ` to ${dateTo}` : ""}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Summary KPI cards */}
      <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
        <StatCard title="Agents Reporting" value={fmt(data.summary.totalAgentsReported)} icon={Users} accent="blue" />
        <StatCard title="Below 6% Threshold" value={fmt(data.summary.agentsBelowThreshold)} icon={AlertCircle} accent={data.summary.agentsBelowThreshold > 0 ? "red" : undefined} sub="Needs attention" />
        <StatCard title="Amber (6–8%)" value={fmt(data.summary.agentsAmber)} accent={data.summary.agentsAmber > 0 ? "amber" : undefined} />
        <StatCard title="Total Value at Risk" value={fmtGbp((data.summary as any).totalValueAtRisk)} accent={(data.summary as any).totalValueAtRisk > 0 ? "red" : "green"}
          sub="Gross cost on sub-6% bookings" />
      </div>

      {/* Agent detail table */}
      <Card className="portal-panel min-w-0">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between flex-wrap gap-3 max-sm:flex-col max-sm:items-start">
            <CardTitle className="text-sm font-semibold">Agent Margin Detail</CardTitle>
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Search agent..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="text-sm border rounded-md px-3 py-1.5 bg-background h-8 w-48 focus:outline-none focus:ring-1 focus:ring-ring"
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                className="text-sm border rounded-md px-2 py-1.5 bg-background h-8 focus:outline-none focus:ring-1 focus:ring-ring"
              >
                <option value="valueAtRisk">Sort: Value at Risk</option>
                <option value="flag">Sort: RAG Status</option>
                <option value="margin">Sort: Lowest Margin</option>
                <option value="claims">Sort: Most Claims</option>
              </select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="portal-table-scroll p-0 overflow-x-auto">
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader>
              <TableRow>
                <TableHead>Agent</TableHead>
                <TableHead className="text-center">Status</TableHead>
                <TableHead className="text-right">Avg Margin</TableHead>
                <TableHead className="text-right">Trend</TableHead>
                <TableHead className="text-right">Bookings</TableHead>
                <TableHead className="text-right">With Data</TableHead>
                <TableHead className="text-right">Value at Risk</TableHead>
                <TableHead className="text-right">Total Commission</TableHead>
                <TableHead className="text-right">Gross Cost</TableHead>
                <TableHead className="text-right">Last Booking</TableHead>
                <TableHead>3-Month Trend</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((a) => {

                return (
                  <TableRow key={a.agentId} className="cursor-pointer hover:bg-muted/50"
                    onClick={() => navigate(`/crm/agents?agent=${a.agentId}`)}
                    title="Click to view agent in CRM">
                    <TableCell>
                      <div className="font-medium text-sm">{a.agentName}</div>
                      <div className="text-xs text-muted-foreground">{a.agentEmail}</div>
                    </TableCell>
                    <TableCell className="text-center">
                      <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold border ${flagColors[a.flag as keyof typeof flagColors]}`}>
                        {a.flag === "red" ? "⚠ Below 6%" : a.flag === "amber" ? "~ 6–8%" : "✓ Healthy"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      <span className={a.avgMarginPct !== null && a.avgMarginPct < 6 ? "text-rose-600" : a.avgMarginPct !== null && a.avgMarginPct < 8 ? "text-amber-600" : "text-emerald-600"}>
                        {fmtPct(a.avgMarginPct)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end">{trendIcon((a as any).trendDirection ?? "flat")}</div>
                    </TableCell>
                    <TableCell className="text-right">{fmt((a as any).totalBookingsCount)}</TableCell>
                    <TableCell className="text-right">{fmt((a as any).bookingsWithMargin)}</TableCell>
                    <TableCell className="text-right">
                      {(a as any).valueAtRisk > 0
                        ? <span className="text-rose-600 font-semibold">{fmtGbp((a as any).valueAtRisk)}</span>
                        : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="text-right">{fmtGbp(a.totalGrossCommission)}</TableCell>
                    <TableCell className="text-right">{fmtGbp(a.totalGrossCost)}</TableCell>
                    <TableCell className="text-right">
                      {(a as any).lastBookingDate ? (
                        <span className="text-xs text-muted-foreground">
                          {new Date((a as any).lastBookingDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" })}
                        </span>
                      ) : <span className="text-muted-foreground text-xs">—</span>}
                    </TableCell>
                    <TableCell>
                      {a.trend.length > 0 ? (
                        <div className="flex items-end gap-0.5 h-8">
                          {a.trend.map((t) => {
                            const height = Math.max(4, Math.min(32, (t.avgMarginPct / 15) * 32));
                            const color = t.avgMarginPct < 6 ? "bg-rose-400" : t.avgMarginPct < 8 ? "bg-amber-400" : "bg-emerald-400";
                            return (
                              <div key={t.month} title={`${t.month}: ${fmtPct(t.avgMarginPct)} (${(t as any).bookingCount ?? 0} bookings)`}
                                className={`w-4 rounded-sm ${color} transition-all`} style={{ height: `${height}px` }} />
                            );
                          })}
                        </div>
                      ) : <span className="text-xs text-muted-foreground">No data</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
              {sorted.length === 0 && (
                <TableRow>
                  <TableCell colSpan={11} className="text-center py-8 text-muted-foreground text-sm">No agents found.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table></div>
        </CardContent>
      </Card>
      <div className="text-xs text-muted-foreground bg-muted/50 rounded-lg p-3">
        <strong>Margin calculation:</strong> Expected commission ÷ gross cost × 100, sourced from registered bookings in real time — no claim required. Red = any booking below 6%, Amber = all bookings between 6–8%, Green = all bookings ≥8%. <strong>Value at Risk</strong> = total gross cost on bookings where margin is below 6% — sorted highest first. Trend arrow compares most recent month to the previous month (±0.5% threshold). Click any row to view the agent in the CRM.
      </div>
    </div>
  );
}

// ─── Calendar-Year Comparison ─────────────────────────────────────────────────
function BusinessPerformanceComparison({ year }: { year: number }) {
  const [cadence, setCadence] = useState<"weekly" | "monthly">("monthly");
  const { data, isLoading, error } = trpc.superAdmin.performanceComparison.useQuery(
    { year, cadence },
    { staleTime: 120_000 },
  );

  if (isLoading) return <LoadingSkeleton />;
  if (error) {
    return (
      <Card className="portal-panel min-w-0 border-rose-200 bg-rose-50">
        <CardContent className="pt-4 text-rose-700 text-sm">Failed to load comparison data. Please try refreshing.</CardContent>
      </Card>
    );
  }
  if (!data) return null;

  const totals = data.selectedYearIsCurrent ? data.yearToDate : data.fullYear;
  const scopeLabel = data.selectedYearIsCurrent
    ? `${year} year to date`
    : `${year} full year`;
  const dataThrough = new Date(data.dataThrough).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const tickLabel = (value: string) => {
    const date = new Date(`${value}T00:00:00Z`);
    return date.toLocaleDateString("en-GB", {
      month: cadence === "monthly" ? "short" : "numeric",
      day: cadence === "weekly" ? "numeric" : undefined,
      timeZone: "UTC",
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 lg:flex-row lg:items-center lg:justify-between max-sm:flex-col max-sm:items-start">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E6F4F1]/20 text-[#1a8a78]"><BarChart2 size={16} /></div>
            <h2 className="text-base font-semibold text-foreground">Year-at-a-Glance Comparison</h2>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Compare the same core measures week by week or month by month, with the full {year} picture kept in view.
          </p>
        </div>
        <div className="flex items-center self-start rounded-lg bg-muted p-1 lg:self-auto" aria-label="Comparison cadence">
          <button
            onClick={() => setCadence("weekly")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${cadence === "weekly" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            Weekly
          </button>
          <button
            onClick={() => setCadence("monthly")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${cadence === "monthly" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            Monthly
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1 max-sm:flex-col max-sm:items-start">
        <p className="text-sm font-medium text-foreground">{scopeLabel}</p>
        <p className="text-xs text-muted-foreground">
          {data.selectedYearIsCurrent ? `Actuals through ${dataThrough}` : "Recorded calendar-year values"}
        </p>
      </div>

      <p className="text-xs text-muted-foreground">JLT retained uses recorded GBP shares and Europe/London periods; local history is unverified. Future or unavailable financial periods are not zero.</p>
      <div className="min-w-0 grid grid-cols-1 gap-4 lg:grid-cols-6">
        <StatCard title="Bookings registered" value={fmt(totals.bookingsRegistered)} icon={BookOpen} accent="blue" sub="Portal registration date" />
        <StatCard title="JLT commission retained" value={fmtRecordedGbp(totals.jltRevenue)} icon={PoundSterling} accent="green" sub="Recorded actual GBP retained share" />
        <StatCard title="Agent payouts" value={fmtGbp(totals.agentPayouts)} icon={PoundSterling} accent="blue" sub="PTS remittance runs" />
        <StatCard title="Commissions paid" value={fmt(totals.commissionsPaid)} icon={CheckCircle2} accent="purple" sub={`${fmtGbp(totals.commissionsPaidValue)} paid to agents`} />
        <StatCard title="New prospects" value={fmt(totals.newProspects)} icon={Target} accent="amber" sub="Recruitment prospects created" />
        <StatCard title="New agents" value={fmt(totals.newAgents)} icon={UserPlus} accent="green" sub="Confirmed joining-fee payments" />
      </div>

      <div className="min-w-0 grid gap-6 xl:grid-cols-2">
        <Card className="portal-panel min-w-0">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">Bookings, Prospects & New Agents</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={270}>
              <BarChart data={data.rows} margin={{ top: 5, right: 8, left: -18, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="periodStart" tickFormatter={tickLabel} tick={{ fontSize: 11 }} interval={cadence === "weekly" ? 3 : 0} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip labelFormatter={(_, payload) => payload[0]?.payload?.period ?? ""} />
                <Legend />
                <Bar dataKey="bookingsRegistered" name="Bookings" fill="#60a5fa" radius={[3, 3, 0, 0]} />
                <Bar dataKey="newProspects" name="Prospects" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                <Bar dataKey="newAgents" name="New agents" fill="#34d399" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card className="portal-panel min-w-0">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold">Commission Activity (£)</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={270}>
              <LineChart data={data.rows} margin={{ top: 5, right: 8, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="periodStart" tickFormatter={tickLabel} tick={{ fontSize: 11 }} interval={cadence === "weekly" ? 3 : 0} />
                <YAxis tick={{ fontSize: 11 }} tickFormatter={(value) => `£${Number(value).toLocaleString("en-GB")}`} />
                <Tooltip labelFormatter={(_, payload) => payload[0]?.payload?.period ?? ""} formatter={(value: number, name: string) => name === "JLT retained" ? fmtRecordedGbp(value) : fmtGbp(value)} />
                <Legend />
                <Line type="monotone" dataKey="jltRevenue" name="JLT retained" stroke="#10b981" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="agentPayouts" name="Agent payouts" stroke="#6366f1" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="commissionsPaidValue" name="Commissions paid" stroke="#a855f7" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card className="portal-panel min-w-0">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-2 max-sm:flex-col max-sm:items-start">
            <div>
              <CardTitle className="text-sm font-semibold">{cadence === "weekly" ? "Weekly" : "Monthly"} Comparison Table</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">Every period is shown, including quiet periods, so the year can be compared without gaps.</p>
            </div>
            <Badge variant="secondary">{data.rows.length} {cadence === "weekly" ? "weeks" : "months"}</Badge>
          </div>
        </CardHeader>
        <CardContent className="portal-table-scroll overflow-x-auto p-0">
          <div className="portal-table-scroll min-w-0"><Table>
            <TableHeader>
              <TableRow>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Bookings</TableHead>
                <TableHead className="text-right">JLT retained</TableHead>
                <TableHead className="text-right">Agent payouts</TableHead>
                <TableHead className="text-right">Claims</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Prospects</TableHead>
                <TableHead className="text-right">New agents</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((row) => (
                <TableRow key={row.periodStart}>
                  <TableCell className="min-w-44 font-medium">{row.period}</TableCell>
                  <TableCell className="text-right">{fmt(row.bookingsRegistered)}</TableCell>
                  <TableCell className="text-right">{fmtRecordedGbp(row.jltRevenue)}</TableCell>
                  <TableCell className="text-right">{fmtGbp(row.agentPayouts)}</TableCell>
                  <TableCell className="text-right"><span className="font-medium">{fmt(row.commissionClaims)}</span><span className="block text-xs text-muted-foreground">{fmtGbp(row.commissionClaimedValue)}</span></TableCell>
                  <TableCell className="text-right"><span className="font-medium">{fmt(row.commissionsPaid)}</span><span className="block text-xs text-muted-foreground">{fmtGbp(row.commissionsPaidValue)}</span></TableCell>
                  <TableCell className="text-right">{fmt(row.newProspects)}</TableCell>
                  <TableCell className="text-right">{fmt(row.newAgents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        </CardContent>
      </Card>

      <div className="rounded-lg bg-muted/50 p-3 text-xs leading-5 text-muted-foreground">
        <strong>Metric definitions:</strong> bookings are counted when registered in the Portal; JLT retained and agent payouts are taken from PTS remittance runs; commission claims are counted when submitted and commissions paid when marked paid; prospects are counted when created; new agents are confirmed joining-fee payments. Financial amounts are actual recorded values, not forecasts.
      </div>
    </div>
  );
}

// ─── Monthly View ─────────────────────────────────────────────────────────────
function MonthlyView({ monthStart }: { monthStart: string }) {
  const { data, isLoading, error } = trpc.superAdmin.monthlyStats.useQuery(
    { monthStart },
    { staleTime: 120_000 }
  );
  if (isLoading) return <LoadingSkeleton />;
  if (error) return (
    <Card className="portal-panel min-w-0 border-rose-200 bg-rose-50">
      <CardContent className="pt-4 text-rose-700 text-sm">Failed to load monthly data. Please try refreshing.</CardContent>
    </Card>
  );
  if (!data) return null;

  const { membership, ddRevenue, bookings, financials, recruitment, staffProductivity, communications, monthlyTrend } = data;
  const [monthYear, monthNumber] = monthStart.split("-").map(Number);
  const nextMonthStart = toISODate(new Date(monthYear, monthNumber, 1, 0, 0, 0, 0));

  return (
    <div className="space-y-6">
      {/* Overview strip */}
      <div className="min-w-0 grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: "Active Agents", value: fmt(membership.totalActiveAgents), color: "text-emerald-600" },
          { label: "Joining-Fee Sign-Ups", value: fmt(membership.newSignupsThisMonth), color: "text-blue-600" },
          { label: "Cancellations", value: fmt(membership.cancellationsThisMonth), color: "text-rose-600" },
          { label: "MRR", value: fmtGbp(ddRevenue.mrrGbp), color: "text-purple-600" },
          { label: "DD Paid Out", value: fmtRecordedGbp(ddRevenue.paidOutThisMonthGbp), color: "text-emerald-600" },
          { label: "New Bookings", value: fmt(bookings.newBookingsThisMonth), color: "text-blue-600" },
          { label: "JLT Revenue", value: fmtRecordedGbp(financials.jltRevenueThisMonth), color: "text-emerald-600" },
          { label: "New Prospects", value: fmt(recruitment.newProspectsThisMonth), color: "text-amber-600" },
        ].map((item) => (
          <div key={item.label} className="bg-card border rounded-lg p-3 text-center">
            <p className="text-xs text-muted-foreground">{item.label}</p>
            <p className={`text-lg font-bold mt-0.5 ${item.color}`}>{item.value}</p>
          </div>
        ))}
      </div>

      <Tabs defaultValue="membership">
        <TabsList className="flex flex-wrap gap-1 h-auto">
          <TabsTrigger value="membership"><Users size={14} className="mr-1" />Membership</TabsTrigger>
          <TabsTrigger value="dd"><CreditCard size={14} className="mr-1" />DD Revenue</TabsTrigger>
          <TabsTrigger value="bookings"><BookOpen size={14} className="mr-1" />Bookings</TabsTrigger>
          <TabsTrigger value="financials"><PoundSterling size={14} className="mr-1" />Financials</TabsTrigger>
          <TabsTrigger value="recruitment"><UserPlus size={14} className="mr-1" />Recruitment</TabsTrigger>
          <TabsTrigger value="staff"><Activity size={14} className="mr-1" />Staff</TabsTrigger>
          <TabsTrigger value="trends"><BarChart2 size={14} className="mr-1" />Trends</TabsTrigger>
          <TabsTrigger value="discount-codes"><Tag size={14} className="mr-1" />Discount Codes</TabsTrigger>
        </TabsList>

        {/* Membership */}
        <TabsContent value="membership" className="space-y-6">
          <SectionHeader title="Membership & Retention" icon={Users} />
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="Total Active Agents" value={fmt(membership.totalActiveAgents)} icon={Users} accent="green" sub={`${fmt(membership.totalPayingAgents)} incl. paused`} />
            <StatCard title="Joining-Fee Sign-Ups" value={fmt(membership.newSignupsThisMonth)} icon={UserPlus} accent="blue"
              wow={{ current: membership.newSignupsThisMonth, prev: membership.newSignupsPrevMonth }} wowLabel="MoM"
              sub="Confirmed joining-fee payments" />
            <StatCard title="Cancellations / In Notice" value={fmt(membership.cancellationsThisMonth)} icon={TrendingDown}
              accent={membership.cancellationsThisMonth > 0 ? "red" : undefined}
              wow={{ current: membership.cancellationsThisMonth, prev: membership.cancellationsPrevMonth, invert: true }} wowLabel="MoM" />
            <StatCard title="Net Growth" value={`${membership.netGrowthThisMonth >= 0 ? "+" : ""}${fmt(membership.netGrowthThisMonth)}`}
              accent={membership.netGrowthThisMonth >= 0 ? "green" : "red"} sub="New minus cancellations" />
          </div>
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatCard title="In Notice Period" value={fmt(membership.inNoticeCount)} accent={membership.inNoticeCount > 0 ? "amber" : undefined} />
            <StatCard title="Paused Agents" value={fmt(membership.pausedCount)} accent={membership.pausedCount > 0 ? "amber" : undefined} />
          </div>
          <DepartureReasonInsights rangeStart={monthStart} rangeEnd={nextMonthStart} title="Agents placed In Notice this month" />
          {membership.tierBreakdown.length > 0 && (
            <Card className="portal-panel min-w-0">
              <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Active Agents by Tier</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {membership.tierBreakdown.sort((a, b) => b.count - a.count).map((tier) => {
                    const pct = membership.totalActiveAgents > 0 ? Math.round((tier.count / membership.totalActiveAgents) * 100) : 0;
                    return (
                      <div key={tier.tier} className="flex items-center gap-3">
                        <div className="w-32 text-sm font-medium truncate">{tier.tier || "Unknown"}</div>
                        <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                          <div className="h-full bg-[#E6F4F1] rounded-full transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="text-sm font-semibold w-16 text-right">{tier.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span></div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* DD Revenue */}
        <TabsContent value="dd" className="space-y-6">
          <SectionHeader title="Direct Debit Revenue" icon={CreditCard} />
          <RecordedFinanceNote metadata={ddRevenue.recordedFinance} />
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="Monthly Recurring Revenue" value={fmtGbp(ddRevenue.mrrGbp)} icon={PoundSterling} accent="blue" sub="Active subscriptions" />
            <StatCard title="DD Paid Out" value={fmtRecordedGbp(ddRevenue.paidOutThisMonthGbp)} icon={CheckCircle2} accent="green"
              wow={recordedComparison(ddRevenue.paidOutThisMonthGbp, ddRevenue.paidOutPrevMonthGbp)} wowLabel="MoM"
              sub={`${fmt(ddRevenue.paidOutThisMonthCount)} recorded GBP payments`} />
            <StatCard title="DD Confirmed (Total)" value={fmtGbp(ddRevenue.confirmedThisMonthGbp)} icon={CreditCard} accent="green"
              wow={{ current: ddRevenue.confirmedThisMonthGbp, prev: ddRevenue.confirmedPrevMonthGbp }} wowLabel="MoM"
              sub={`${fmt(ddRevenue.confirmedThisMonthCount)} payments total`} />
            <StatCard title="Failed Payments" value={fmt(ddRevenue.failedThisMonthCount)} icon={AlertCircle}
              accent={ddRevenue.failedThisMonthCount > 0 ? "red" : undefined}
              sub={`${fmtGbp(ddRevenue.failedThisMonthGbp)} at risk`} />
          </div>
          {/* DD split: subscription vs joining fees */}
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="Subscription DD Confirmed" value={fmtGbp((ddRevenue as any).subscriptionConfirmedThisMonthGbp)} icon={CreditCard} accent="blue"
              sub={`${fmt((ddRevenue as any).subscriptionConfirmedThisMonthCount)} monthly DD collections`} />
            <StatCard title="Joining Fees Confirmed" value={fmtGbp((ddRevenue as any).joiningFeeConfirmedThisMonthGbp)} icon={UserPlus} accent="green"
              sub={`${fmt((ddRevenue as any).joiningFeeConfirmedThisMonthCount)} new member joining fees`} />
          </div>
        </TabsContent>

        {/* Bookings */}
        <TabsContent value="bookings" className="space-y-6">
          <SectionHeader title="Bookings & Pipeline" icon={BookOpen} />
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="New Bookings" value={fmt(bookings.newBookingsThisMonth)} icon={BookOpen} accent="blue"
              wow={{ current: bookings.newBookingsThisMonth, prev: bookings.newBookingsPrevMonth }} wowLabel="MoM" />
            <StatCard title="Pipeline Moves" value={fmt(bookings.pipelineMovesThisMonth)} icon={ArrowRight} />
            <StatCard title="Amendments (New)" value={fmt(bookings.amendmentsThisMonth)} icon={FileEdit}
              accent={bookings.amendmentsThisMonth > 0 ? "amber" : undefined} />
            <StatCard title="Amendments Actioned" value={fmt(bookings.amendmentsActionedThisMonth)} icon={CheckCircle2} accent="green" />
          </div>
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="Refunds (New)" value={fmt(bookings.refundsThisMonth)} icon={RotateCcw}
              accent={bookings.refundsThisMonth > 0 ? "amber" : undefined} />
            <StatCard title="Flight Requests (New)" value={fmt(bookings.flightRequestsThisMonth)} />
            <StatCard title="Flight Requests (Pending)" value={fmt(bookings.flightRequestsPending)}
              accent={bookings.flightRequestsPending > 0 ? "amber" : undefined} />
          </div>
          {bookings.pipelineStageDistribution.length > 0 && (
            <Card className="portal-panel min-w-0">
              <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Current Pipeline Distribution</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {bookings.pipelineStageDistribution.map((s) => {
                    const total = bookings.pipelineStageDistribution.reduce((a, b) => a + b.count, 0);
                    const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
                    return (
                      <div key={s.stage} className="flex items-center gap-3">
                        <div className="w-40 text-sm font-medium truncate">{STAGE_LABELS[s.stage] ?? s.stage}</div>
                        <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                          <div className="h-full bg-[#E6F4F1] rounded-full transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="text-sm font-semibold w-16 text-right">{s.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span></div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Financials */}
        <TabsContent value="financials" className="space-y-6">
          <SectionHeader title="Financials" icon={PoundSterling} />
          <RecordedFinanceNote metadata={financials.recordedFinance} />
          {/* Income after VAT — prominent top card spanning full width */}
          <div className="min-w-0 grid grid-cols-1 gap-4">
            <FinancialsIncomeCard income={financials.incomeAfterVat} periodLabel="This Month" />
            <PtsFileIncome reportingFrom={monthStart} recordedIncomeMinor={financials.incomeAfterVat?.available ? financials.incomeAfterVat.incomeAfterVatMinor : null} compact />
          </div>
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="JLT Revenue (Remittance)" value={fmtRecordedGbp(financials.jltRevenueThisMonth)} icon={PoundSterling} accent="green"
              wow={recordedComparison(financials.jltRevenueThisMonth, financials.jltRevenuePrevMonth)} wowLabel="MoM" sub="Actual retained GBP share from PTS" />
            <StatCard title="Agent Payouts" value={fmtGbp(financials.agentPayoutsThisMonth)} icon={PoundSterling} accent="blue" sub="80% agent share from PTS remittance" />
            <StatCard title="Commission Claims (New)" value={fmt(financials.commissionClaimsThisMonth)} sub={`${fmtGbp(financials.commissionClaimsGrossThisMonth)} gross`} />
            <StatCard title="Commissions Paid" value={fmt(financials.commissionClaimsPaidThisMonth)} icon={CheckCircle2} accent="green"
              sub={`${fmtGbp(financials.commissionClaimsPaidGrossThisMonth)} from expected commission`} />
          </div>
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="Reimbursements Paid" value={fmt(financials.reimbursementsPaidThisMonth)} icon={CheckCircle2} accent="green"
              sub={`${fmtGbp(financials.reimbursementsPaidTotalThisMonth)} total`} />
            <StatCard title="Reimbursements Scheduled" value={fmt(financials.reimbursementsScheduledCount)} icon={Clock}
              accent={financials.reimbursementsScheduledCount > 0 ? "blue" : undefined}
              sub={`${fmtGbp(financials.reimbursementsScheduledTotal)} scheduled`} />
            <StatCard title="Reimbursements Pending" value={fmt(financials.reimbursementsPendingCount)} icon={Clock}
              accent={financials.reimbursementsPendingCount > 0 ? "amber" : undefined}
              sub={`${fmtGbp(financials.reimbursementsPendingTotal)} outstanding`} />
          </div>
        </TabsContent>

        {/* Recruitment */}
        <TabsContent value="recruitment" className="space-y-6">
          <SectionHeader title="Recruitment Pipeline" icon={UserPlus} />
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
            <StatCard title="New Prospects" value={fmt(recruitment.newProspectsThisMonth)} icon={UserPlus} accent="blue"
              wow={{ current: recruitment.newProspectsThisMonth, prev: recruitment.newProspectsPrevMonth }} wowLabel="MoM" />
            <StatCard title="Won in Recruitment" value={fmt(recruitment.wonProspectsThisMonth)} icon={CheckCircle2} accent="green"
              sub={`${fmt(recruitment.wonProspectsThisMonth)} CRM conversion${recruitment.wonProspectsThisMonth === 1 ? "" : "s"}${recruitment.directJoinersThisMonth ? ` • ${fmt(recruitment.directJoinersThisMonth)} direct join${recruitment.directJoinersThisMonth === 1 ? "" : "s"}` : ""}`} />
            <StatCard title="Conversion Rate (All Time)" value={fmtPct(recruitment.conversionRate)} icon={Target} accent="purple" />
            <StatCard title="Avg Time to Sign-Up" value={`${recruitment.avgTimeToSignupDays}d`} icon={Clock} sub="Enquiry to won" />
          </div>
          <div className="min-w-0 grid grid-cols-1 md:grid-cols-3 gap-4">
            <StatCard title="Total Enquiries" value={fmt(recruitment.totalEnquiries)} />
            <StatCard title="Total Applications" value={fmt(recruitment.totalApplications)} />
            <StatCard title="Total Recruitment Wins" value={fmt(recruitment.totalWon)} accent="green" />
          </div>
          {recruitment.funnel.length > 0 && (
            <Card className="portal-panel min-w-0">
              <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Current Recruitment Funnel</CardTitle></CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {recruitment.funnel.sort((a, b) => b.count - a.count).map((s) => {
                    const total = recruitment.funnel.reduce((acc, r) => acc + r.count, 0);
                    const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
                    return (
                      <div key={s.stage} className="flex items-center gap-3">
                        <div className="w-44 text-sm font-medium truncate">{RECRUITMENT_STAGE_LABELS[s.stage] ?? s.stage}</div>
                        <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                          <div className="h-full bg-[#E6F4F1] rounded-full transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="text-sm font-semibold w-16 text-right">{s.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span></div>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Staff */}
        <TabsContent value="staff" className="space-y-6">
          <SectionHeader title="Staff Productivity (This Month)" icon={Activity} />
          <div className="min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3 sm:max-w-md">
            <StatCard title="Messages Sent" value={fmt(communications.sharedMessagesSentThisMonth)} icon={MessageSquare} accent="blue" />
            <StatCard title="Agent Replies" value={fmt(communications.agentRepliesThisMonth)} icon={MessageSquare} accent="green" />
          </div>
          {staffProductivity.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground text-sm">No staff activity recorded for this month.</div>
          ) : (
            <Card className="portal-panel min-w-0">
              <CardContent className="portal-table-scroll p-0 overflow-x-auto">
                <div className="portal-table-scroll min-w-0"><Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Team Member</TableHead>
                      <TableHead className="text-right">Pipeline Moves</TableHead>
                      <TableHead className="text-right">Tasks Done</TableHead>
                      <TableHead className="text-right">Amendments</TableHead>
                      <TableHead className="text-right">Comm. Paid</TableHead>
                      <TableHead className="text-right">Reimb. Paid</TableHead>
                      <TableHead className="text-right">Status Changes</TableHead>
                      <TableHead className="text-right">Notes</TableHead>
                      <TableHead className="text-right">Messages Sent</TableHead>
                      <TableHead className="text-right">Agent Replies</TableHead>
                      <TableHead className="text-right">Recruitment</TableHead>
                      <TableHead className="text-right font-semibold bg-muted/50">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {staffProductivity.map((s: any, idx: number) => (
                      <TableRow key={s.adminId} className={idx === 0 ? "bg-[#70FFE8]/5" : ""}>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            {idx === 0 && <span className="text-[10px] font-bold text-[#1a8a78] bg-[#E6F4F1]/20 px-1.5 py-0.5 rounded">TOP</span>}
                            {s.adminName}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">{s.pipelineMoves || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.tasksCompleted || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.amendmentsActioned || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.commissionsPaid || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.reimbursementsPaid || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.statusChanges || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.bookingNotes || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.sharedMessagesSent || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.agentRepliesReceived || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">{s.recruitmentMoves || <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right font-bold text-foreground bg-muted/50">{s.totalActions}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table></div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* 12-Month Trends */}
        <TabsContent value="trends" className="space-y-6">
          <SectionHeader title="12-Month Trend Analysis" icon={BarChart2} />
          <p className="text-xs text-muted-foreground">Recorded GBP financial history; completeness is unverified. Missing evidence is unavailable, not zero. The current month stops at the report cutoff; non-GBP payments are excluded without FX.</p>
          {monthlyTrend.length > 0 ? (
            <>
              {/* Revenue & DD */}
              <Card className="portal-panel min-w-0">
                <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Revenue Trends (£)</CardTitle></CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={260}>
                    <LineChart data={monthlyTrend} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => `£${(v / 1000).toFixed(0)}k`} />
                      <Tooltip formatter={(v: number) => fmtRecordedGbp(v)} />
                      <Legend />
                      <Line type="monotone" dataKey="jltRevenue" name="JLT Revenue" stroke="#70FFE8" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="ddPaidOut" name="DD Paid Out" stroke="#6366f1" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              {/* Membership */}
              <Card className="portal-panel min-w-0">
                <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Membership Trends</CardTitle></CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={monthlyTrend} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Legend />
                      <Bar dataKey="newSignups" name="New Sign-Ups" fill="#70FFE8" radius={[2, 2, 0, 0]} />
                      <Bar dataKey="cancellations" name="Cancellations" fill="#f87171" radius={[2, 2, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              {/* Bookings & Recruitment */}
              <Card className="portal-panel min-w-0">
                <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Bookings & Recruitment Trends</CardTitle></CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={240}>
                    <LineChart data={monthlyTrend} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Legend />
                      <Line type="monotone" dataKey="newBookings" name="New Bookings" stroke="#60a5fa" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="newProspects" name="New Prospects" stroke="#f59e0b" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="commissionClaims" name="Commission Claims" stroke="#a78bfa" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              {/* Raw data table */}
              <Card className="portal-panel min-w-0">
                <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Monthly Data Table</CardTitle></CardHeader>
                <CardContent className="portal-table-scroll p-0 overflow-x-auto">
                  <div className="portal-table-scroll min-w-0"><Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Month</TableHead>
                        <TableHead className="text-right">New Sign-Ups</TableHead>
                        <TableHead className="text-right">Cancellations</TableHead>
                        <TableHead className="text-right">New Bookings</TableHead>
                        <TableHead className="text-right">DD Paid Out</TableHead>
                        <TableHead className="text-right">JLT Revenue</TableHead>
                        <TableHead className="text-right">Comm. Claims</TableHead>
                        <TableHead className="text-right">New Prospects</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...monthlyTrend].reverse().map((m) => (
                        <TableRow key={m.month}>
                          <TableCell className="font-medium">{m.month}{m.partial ? " · to date" : ""}</TableCell>
                          <TableCell className="text-right">{fmt(m.newSignups)}</TableCell>
                          <TableCell className="text-right">{fmt(m.cancellations)}</TableCell>
                          <TableCell className="text-right">{fmt(m.newBookings)}</TableCell>
                          <TableCell className="text-right">{fmtRecordedGbp(m.ddPaidOut)}{m.recordedFinance.excludedNonGbpPaymentCount != null && m.recordedFinance.excludedNonGbpPaymentCount > 0 && <span className="block text-xs text-muted-foreground">{m.recordedFinance.excludedNonGbpPaymentCount} non-GBP excluded</span>}</TableCell>
                          <TableCell className="text-right">{fmtRecordedGbp(m.jltRevenue)}</TableCell>
                          <TableCell className="text-right">{fmt(m.commissionClaims)}</TableCell>
                          <TableCell className="text-right">{fmt(m.newProspects)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table></div>
                </CardContent>
              </Card>
            </>
          ) : (
            <div className="text-center py-12 text-muted-foreground text-sm">No trend data available.</div>
          )}
        </TabsContent>

        {/* Discount Codes (weekly view) */}
        <TabsContent value="discount-codes">
          <DiscountCodesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Discount Codes Management Tab ──────────────────────────────────────────────────────────────────────
function DiscountCodesTab() {
  const utils = trpc.useUtils();
  const { data: codes = [], isLoading } = trpc.superAdmin.listDiscountCodes.useQuery();
  const createMutation = trpc.superAdmin.createDiscountCode.useMutation({
    onSuccess: () => { utils.superAdmin.listDiscountCodes.invalidate(); toast.success("Code created"); setShowCreate(false); resetForm(); },
    onError: (e) => toast.error(e.message),
  });
  const updateMutation = trpc.superAdmin.updateDiscountCode.useMutation({
    onSuccess: () => { utils.superAdmin.listDiscountCodes.invalidate(); toast.success("Updated"); },
    onError: (e) => toast.error(e.message),
  });
  const deleteMutation = trpc.superAdmin.deleteDiscountCode.useMutation({
    onSuccess: () => { utils.superAdmin.listDiscountCodes.invalidate(); toast.success("Code deleted"); setDeleteId(null); },
    onError: (e) => toast.error(e.message),
  });

  const [showCreate, setShowCreate] = useState(false);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [form, setForm] = useState({ code: "", description: "", soloFee: "", duoFee: "", trioFee: "", maxUses: "", expiresAt: "" });
  const resetForm = () => setForm({ code: "", description: "", soloFee: "", duoFee: "", trioFee: "", maxUses: "", expiresAt: "" });

  const handleCreate = () => {
    if (!form.code.trim()) { toast.error("Code is required"); return; }
    createMutation.mutate({
      code: form.code.trim(),
      description: form.description || undefined,
      soloFeePence: form.soloFee ? Math.round(parseFloat(form.soloFee) * 100) : undefined,
      duoFeePence: form.duoFee ? Math.round(parseFloat(form.duoFee) * 100) : undefined,
      trioFeePence: form.trioFee ? Math.round(parseFloat(form.trioFee) * 100) : undefined,
      maxUses: form.maxUses ? parseInt(form.maxUses) : undefined,
      expiresAt: form.expiresAt || undefined,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between max-sm:flex-col max-sm:items-start">
        <div>
          <h3 className="text-lg font-semibold">Discount Codes</h3>
          <p className="text-sm text-muted-foreground">Manage joining fee discount codes for honoured prospects.</p>
        </div>
        <Button onClick={() => setShowCreate(true)} size="sm"><Plus size={14} className="mr-1" />New Code</Button>
      </div>

      {/* Info banner */}
      <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm text-amber-800">
        <strong>How it works:</strong> When a prospect reaches the payment step, they can enter a discount code.
        If the code is valid, the joining fee is reduced to the amount you set here.
        Leave a fee blank to automatically use the legacy price (Solo £297 / Duo £447 / Trio £597).
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : codes.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <Tag size={40} className="mx-auto mb-3 opacity-30" />
          <p className="font-medium">No discount codes yet</p>
          <p className="text-sm">Create one to allow honoured prospects to pay the old price.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {codes.map((dc) => (
            <Card key={dc.id} className="portal-panel min-w-0">
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-4 max-sm:flex-col max-sm:items-start">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-base tracking-wide">{dc.code}</span>
                      <Badge variant={dc.isActive ? "default" : "secondary"}>{dc.isActive ? "Active" : "Inactive"}</Badge>
                      {dc.maxUses != null && (
                        <Badge variant="outline" className="text-xs">{dc.usedCount}/{dc.maxUses} uses</Badge>
                      )}
                      {dc.maxUses == null && dc.usedCount > 0 && (
                        <Badge variant="outline" className="text-xs">{dc.usedCount} uses</Badge>
                      )}
                    </div>
                    {dc.description && <p className="text-sm text-muted-foreground mt-1">{dc.description}</p>}
                    <div className="flex gap-4 mt-2 text-xs text-muted-foreground flex-wrap">
                      <span>Solo: <strong className="text-foreground">{dc.soloFeePence != null ? fmtGbp(dc.soloFeePence / 100) : "Legacy (£297)"}</strong></span>
                      <span>Duo: <strong className="text-foreground">{dc.duoFeePence != null ? fmtGbp(dc.duoFeePence / 100) : "Legacy (£447)"}</strong></span>
                      <span>Trio: <strong className="text-foreground">{dc.trioFeePence != null ? fmtGbp(dc.trioFeePence / 100) : "Legacy (£597)"}</strong></span>
                      {dc.expiresAt && <span>Expires: <strong className="text-foreground">{new Date(dc.expiresAt).toLocaleDateString("en-GB")}</strong></span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Switch
                      checked={dc.isActive}
                      onCheckedChange={(v) => updateMutation.mutate({ id: dc.id, isActive: v })}
                    />
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-rose-500 hover:text-rose-600" onClick={() => setDeleteId(dc.id)}>
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Create dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-md">
          <DialogHeader><DialogTitle>Create Discount Code</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Code <span className="text-rose-500">*</span></Label>
              <Input value={form.code} onChange={e => setForm(f => ({...f, code: e.target.value.toUpperCase()}))} placeholder="e.g. HONOUR" className="mt-1 uppercase" />
            </div>
            <div>
              <Label>Description (internal note)</Label>
              <Input value={form.description} onChange={e => setForm(f => ({...f, description: e.target.value}))} placeholder="e.g. Legacy price for pre-June 2026 prospects" className="mt-1" />
            </div>
            <div className="portal-form-grid min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <Label className="text-xs">Solo fee (£)</Label>
                <Input type="number" value={form.soloFee} onChange={e => setForm(f => ({...f, soloFee: e.target.value}))} placeholder="297" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Duo fee (£)</Label>
                <Input type="number" value={form.duoFee} onChange={e => setForm(f => ({...f, duoFee: e.target.value}))} placeholder="447" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Trio fee (£)</Label>
                <Input type="number" value={form.trioFee} onChange={e => setForm(f => ({...f, trioFee: e.target.value}))} placeholder="597" className="mt-1" />
              </div>
            </div>
            <p className="text-xs text-muted-foreground -mt-2">Leave blank to use legacy prices automatically.</p>
            <div className="portal-form-grid min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Max uses (blank = unlimited)</Label>
                <Input type="number" value={form.maxUses} onChange={e => setForm(f => ({...f, maxUses: e.target.value}))} placeholder="Unlimited" className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Expires on</Label>
                <Input type="date" value={form.expiresAt} onChange={e => setForm(f => ({...f, expiresAt: e.target.value}))} className="mt-1" />
              </div>
            </div>
            <div className="portal-action-row flex flex-col gap-2 pt-2 sm:flex-row">
              <Button onClick={handleCreate} disabled={createMutation.isPending} className="flex-1">
                {createMutation.isPending ? "Creating..." : "Create Code"}
              </Button>
              <Button variant="outline" onClick={() => { setShowCreate(false); resetForm(); }}>Cancel</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={deleteId != null} onOpenChange={(o) => !o && setDeleteId(null)}>
        <AlertDialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete discount code?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone. Prospects who already had this code applied to their session will still pay the discounted price.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-rose-500 hover:bg-rose-600" onClick={() => deleteId != null && deleteMutation.mutate({ id: deleteId })}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function SuperAdminDashboard() {
  const { user } = useAuth();
  const [viewMode, setViewMode] = useState<"week" | "month" | "comparison" | "payouts" | "workload">(() => initialSuperAdminView(typeof window === "undefined" ? "" : window.location.search));
  const [currentMonday, setCurrentMonday] = useState(() => getMondayOfWeek(new Date()));
  const [currentMonth, setCurrentMonth] = useState(() => getFirstOfMonth(new Date()));
  const [comparisonYear, setComparisonYear] = useState(() => new Date().getFullYear());
  const [drillDown, setDrillDown] = useState<DrillDownType>(null);
  const [mentionTaskFilter, setMentionTaskFilter] = useState<"all" | "open" | "in_progress" | "overdue">("all");
  const weekStartStr = useMemo(() => toISODate(currentMonday), [currentMonday]);
  const monthStartStr = useMemo(() => toISODate(currentMonth), [currentMonth]);

  const isCurrentWeek = useMemo(() => {
    const thisMonday = getMondayOfWeek(new Date());
    return currentMonday.getTime() === thisMonday.getTime();
  }, [currentMonday]);
  const isCurrentMonth = useMemo(() => {
    const thisMonth = getFirstOfMonth(new Date());
    return currentMonth.getTime() === thisMonth.getTime();
  }, [currentMonth]);

  const [reconcileResults, setReconcileResults] = useState<null | { totalChecked: number; linked: number; notFound: number; errors: number; results: Array<{ name: string; email: string; status: string; subscriptionId?: string; error?: string }> }>(null);
  const [showReconcileDialog, setShowReconcileDialog] = useState(false);
  const reconcileMutation = trpc.gocardless.reconcileUnlinked.useMutation({
    onSuccess: (result) => {
      setReconcileResults(result);
      setShowReconcileDialog(true);
      toast.success(`Reconciliation complete: ${result.linked} linked, ${result.notFound} not found in GC`);
    },
    onError: (e) => toast.error(`Reconciliation failed: ${e.message}`),
  });

  const mandateSyncMutation = trpc.crm.mandateSync.sync.useMutation({
    onSuccess: (result) => {
      toast.success(`Mandate sync complete: ${result.updated} updated, ${result.unchanged} unchanged${result.failed > 0 ? `, ${result.failed} failed` : ""}`);
      mandateSummaryQ.refetch();
    },
    onError: (e) => toast.error(`Sync failed: ${e.message}`),
  });
  const mandateSummaryQ = trpc.crm.mandateSync.summary.useQuery();

  const { data, isLoading, error } = trpc.superAdmin.weeklyStats.useQuery(
    { weekStart: weekStartStr },
    { staleTime: 60_000, enabled: viewMode === "week" }
  );
  const { data: mentionTaskOversight } = trpc.superAdmin.outstandingMentionTasks.useQuery(undefined, {
    staleTime: 30_000,
  });
  const filteredMentionTasks = (mentionTaskOversight?.tasks ?? []).filter((task) =>
    mentionTaskFilter === "all"
      ? true
      : mentionTaskFilter === "overdue"
      ? task.isOverdue
      : task.status === mentionTaskFilter
  );

  function prevWeek() {
    setCurrentMonday((d) => { const n = new Date(d); n.setDate(d.getDate() - 7); return n; });
  }
  function nextWeek() {
    if (isCurrentWeek) return;
    setCurrentMonday((d) => { const n = new Date(d); n.setDate(d.getDate() + 7); return n; });
  }
  function prevMonth() {
    setCurrentMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1, 0, 0, 0, 0));
  }
  function nextMonth() {
    if (isCurrentMonth) return;
    setCurrentMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1, 0, 0, 0, 0));
  }
  function prevComparisonYear() {
    setComparisonYear((year) => year - 1);
  }
  function nextComparisonYear() {
    if (comparisonYear >= new Date().getFullYear()) return;
    setComparisonYear((year) => year + 1);
  }

  if (user?.role !== "super_admin") {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center space-y-2">
          <AlertCircle size={40} className="mx-auto text-rose-500" />
          <p className="text-lg font-semibold">Access Restricted</p>
          <p className="text-sm text-muted-foreground">This area is only accessible to Super Admins.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="portal-page portal-v2-page space-y-5 p-0 sm:p-2">
      <header className="portal-v2-hero flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="portal-v2-eyebrow">Super Admin workspace</p>
          <h1 className="text-2xl font-bold text-foreground">Business Intelligence</h1>
          <p className="mt-1 text-sm text-muted-foreground">Performance, workload and recorded income — choose the work you need to review.</p>
        </div>
      </header>
      <nav aria-label="Business intelligence views" className="portal-v2-toolbar">
          {/* View mode toggle */}
          <div className="flex flex-wrap items-center bg-muted rounded-lg p-1 gap-1">
            <button
              type="button"
              onClick={() => setViewMode("workload")}
              aria-pressed={viewMode === "workload"}
              className={`px-3 py-1.5 rounded-md text-sm font-semibold transition-colors ${viewMode === "workload" ? "bg-[#B6DDD8] text-[#24343D] shadow-sm" : "text-[#25736F] bg-[#E6F4F1] hover:bg-[#D9EFEC]"}`}
            >
              <Activity size={13} className="inline mr-1" />Workload &amp; Productivity
            </button>
            <button
              onClick={() => setViewMode("week")}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${viewMode === "week" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Clock size={13} className="inline mr-1" />Weekly
            </button>
            <button
              onClick={() => setViewMode("month")}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${viewMode === "month" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              <Calendar size={13} className="inline mr-1" />Monthly
            </button>
            <button
              onClick={() => setViewMode("comparison")}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${viewMode === "comparison" ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              <BarChart2 size={13} className="inline mr-1" />Compare
            </button>
            <button
              onClick={() => setViewMode("payouts")}
              className={`px-3 py-1.5 rounded-md text-sm font-semibold transition-colors ${viewMode === "payouts" ? "bg-emerald-100 text-emerald-900 shadow-sm" : "text-emerald-700 hover:bg-emerald-50"}`}
            >
              <PoundSterling size={13} className="inline mr-1" />GoCardless payouts
            </button>
          </div>

      </nav>
      <div className={`portal-v2-workspace grid items-start gap-5 ${viewMode === "workload" || viewMode === "payouts" ? "portal-v2-workspace-single" : "xl:grid-cols-[minmax(0,1fr)_280px]"}`}>
        {viewMode !== "workload" && viewMode !== "payouts" && (
        <aside className="portal-v2-rail min-w-0 space-y-4 min-[1100px]:order-2" aria-label="Reporting period and income context">
          {(viewMode === "week" || viewMode === "month" || viewMode === "comparison") && (
            <section className="portal-v2-section space-y-3 p-4" aria-label="Selected reporting period">
              <h2 className="text-sm font-semibold">Reporting period</h2>
          {/* Period navigator */}
          {viewMode === "week" ? (
            <div className="flex items-center gap-2 bg-muted rounded-lg px-3 py-2">
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={prevWeek}><ChevronLeft size={16} /></Button>
              <span className="text-sm font-medium min-w-0 text-center">
                {isCurrentWeek ? "This Week · " : ""}{formatWeekLabel(currentMonday)}
              </span>
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={nextWeek} disabled={isCurrentWeek}><ChevronRight size={16} /></Button>
            </div>
          ) : viewMode === "month" ? (
            <div className="flex items-center gap-2 bg-muted rounded-lg px-3 py-2">
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={prevMonth}><ChevronLeft size={16} /></Button>
              <span className="text-sm font-medium min-w-0 text-center">
                {isCurrentMonth ? "This Month · " : ""}{formatMonthLabel(currentMonth)}
              </span>
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={nextMonth} disabled={isCurrentMonth}><ChevronRight size={16} /></Button>
            </div>
          ) : viewMode === "comparison" ? (
            <div className="flex items-center gap-2 bg-muted rounded-lg px-3 py-2">
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={prevComparisonYear}><ChevronLeft size={16} /></Button>
              <span className="text-sm font-medium min-w-0 text-center">{comparisonYear} comparison</span>
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={nextComparisonYear} disabled={comparisonYear >= new Date().getFullYear()}><ChevronRight size={16} /></Button>
            </div>
          ) : null}
            </section>
          )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-950 max-sm:flex-col max-sm:items-start"><div><p className="font-semibold">Joining fees and membership income already paid out</p><p className="mt-1 text-sm">Use the dedicated GoCardless report for exact payment counts, gross amounts, payers and acquisition sources by payout-event date—not collection or joining date.</p></div><Button variant="outline" onClick={() => setViewMode("payouts")}>View GoCardless payouts <ArrowRight className="ml-2" size={16} /></Button></div>

        </aside>
        )}
        <div className="portal-v2-main min-w-0 space-y-5 min-[1100px]:order-1" aria-label="Selected business report">
          {viewMode === "workload" && <StaffWorkloadReport />}
          {viewMode === "payouts" && <GoCardlessIncomeReport />}
      {/* Calendar-year comparison */}
      {viewMode === "comparison" && <BusinessPerformanceComparison year={comparisonYear} />}

      {/* Monthly view */}
      {viewMode === "month" && <MonthlyView monthStart={monthStartStr} />}

      {/* Weekly view */}
      {viewMode === "week" && (
        <>
          {isLoading && <LoadingSkeleton />}
          {error && (
            <Card className="portal-panel min-w-0 border-rose-200 bg-rose-50">
              <CardContent className="pt-4 text-rose-700 text-sm">Failed to load dashboard data. Please try refreshing.</CardContent>
            </Card>
          )}

          {data && (
            <>
              {/* Overview strip */}
              <div className="min-w-0 grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  { label: "Active Agents", value: fmt(data.membership.totalActiveAgents), color: "text-emerald-600" },
                  { label: "Joining-Fee Sign-Ups", value: fmt(data.membership.newSignupsThisWeek), color: "text-blue-600" },
                  { label: "Cancellations", value: fmt(data.membership.cancellationsThisWeek), color: "text-rose-600" },
                  { label: "MRR", value: fmtGbp(data.ddRevenue.mrrGbp), color: "text-purple-600" },
                  { label: "DD Confirmed", value: fmtGbp(data.ddRevenue.confirmedThisWeekGbp), color: "text-emerald-600" },
                  { label: "New Bookings", value: fmt(data.bookings.newBookingsThisWeek), color: "text-blue-600" },
                  { label: "JLT Revenue", value: fmtRecordedGbp(data.financials.jltRevenueThisWeek), color: "text-emerald-600" },
                  { label: "New Prospects", value: fmt(data.recruitment.newProspectsThisWeek), color: "text-amber-600" },
                ].map((item) => (
                  <div key={item.label} className="bg-card border rounded-lg p-3 text-center">
                    <p className="text-xs text-muted-foreground">{item.label}</p>
                    <p className={`text-lg font-bold mt-0.5 ${item.color}`}>{item.value}</p>
                  </div>
                ))}
              </div>

              <Tabs defaultValue="membership">
                <TabsList className="flex flex-wrap gap-1 h-auto">
                  <TabsTrigger value="membership"><Users size={14} className="mr-1" />Membership</TabsTrigger>
                  <TabsTrigger value="dd"><CreditCard size={14} className="mr-1" />DD Revenue</TabsTrigger>
                  <TabsTrigger value="bookings"><BookOpen size={14} className="mr-1" />Bookings</TabsTrigger>
                  <TabsTrigger value="financials"><PoundSterling size={14} className="mr-1" />Financials</TabsTrigger>
                  <TabsTrigger value="recruitment"><UserPlus size={14} className="mr-1" />Recruitment</TabsTrigger>
                  <TabsTrigger value="staff"><Activity size={14} className="mr-1" />Staff</TabsTrigger>
                  <TabsTrigger value="comms"><Mail size={14} className="mr-1" />Comms</TabsTrigger>
                  <TabsTrigger value="margin"><Percent size={14} className="mr-1" />Margins</TabsTrigger>
                  <TabsTrigger value="discount-codes"><Tag size={14} className="mr-1" />Discount Codes</TabsTrigger>
                </TabsList>

                {/* ── MEMBERSHIP TAB ── */}
                <TabsContent value="membership" className="space-y-6">
                  <SectionHeader title="Membership & Retention" icon={Users} />
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Total Active Agents" value={fmt(data.membership.totalActiveAgents)} icon={Users} accent="green"
                      sub={`${fmt(data.membership.totalPayingAgents)} incl. paused`} />
                    <StatCard title="Joining-Fee Sign-Ups" value={fmt(data.membership.newSignupsThisWeek)} icon={UserPlus} accent="blue"
                      wow={{ current: data.membership.newSignupsThisWeek, prev: data.membership.newSignupsPrevWeek }}
                      sub="Joining fee payments confirmed"
                      onClick={() => setDrillDown("signups")} />
                    <StatCard title="Cancellations / In Notice" value={fmt(data.membership.cancellationsThisWeek)} icon={TrendingDown}
                      accent={data.membership.cancellationsThisWeek > 0 ? "red" : undefined}
                      wow={{ current: data.membership.cancellationsThisWeek, prev: data.membership.cancellationsPrevWeek, invert: true }}
                      onClick={() => setDrillDown("cancellations")} />
                    <StatCard title="Net Growth" value={`${data.membership.netGrowthThisWeek >= 0 ? "+" : ""}${fmt(data.membership.netGrowthThisWeek)}`}
                      accent={data.membership.netGrowthThisWeek >= 0 ? "green" : "red"} sub="New minus cancellations" />
                  </div>
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-3 gap-4">
                    <StatCard title="In Notice Period" value={fmt(data.membership.inNoticeCount)} accent={data.membership.inNoticeCount > 0 ? "amber" : undefined}
                      sub="Agents serving notice" link="/crm/agents" />
                    <StatCard title="Paused Agents" value={fmt(data.membership.pausedCount)} accent={data.membership.pausedCount > 0 ? "amber" : undefined}
                      sub="Temporarily paused" link="/crm/agents" />
                  </div>
                  <DepartureReasonInsights rangeStart={weekStartStr} rangeEnd={addDaysToIsoDate(weekStartStr, 7)} title="Agents placed In Notice this week" />
                  {data.membership.tierBreakdown.length > 0 && (
                    <Card className="portal-panel min-w-0">
                      <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Active Agents by Membership Tier</CardTitle></CardHeader>
                      <CardContent>
                        <div className="space-y-3">
                          {data.membership.tierBreakdown.sort((a, b) => b.count - a.count).map((tier) => {
                            const pct = data.membership.totalActiveAgents > 0 ? Math.round((tier.count / data.membership.totalActiveAgents) * 100) : 0;
                            return (
                              <div key={tier.tier} className="flex items-center gap-3">
                                <div className="w-32 text-sm font-medium truncate">{tier.tier || "Unknown"}</div>
                                <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                                  <div className="h-full bg-[#E6F4F1] rounded-full transition-all" style={{ width: `${pct}%` }} />
                                </div>
                                <div className="text-sm font-semibold w-16 text-right">
                                  {tier.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>

                {/* ── DD REVENUE TAB ── */}
                <TabsContent value="dd" className="space-y-6">
                  <SectionHeader title="Direct Debit Revenue (GoCardless)" icon={CreditCard} />
                  <RecordedFinanceNote metadata={data.ddRevenue.recordedFinance} />
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Active Subscriptions" value={fmt(data.ddRevenue.activeSubscriptions)} icon={CheckCircle2} accent="green"
                      sub={`${fmt(data.ddRevenue.totalGcSubscriptions)} incl. paused`} onClick={() => setDrillDown("subscriptions")} />
                    <StatCard title="Monthly Recurring Revenue" value={fmtGbp(data.ddRevenue.mrrGbp)} icon={PoundSterling} accent="blue" sub="Based on active subscriptions" />
                    <StatCard title="DD Confirmed This Week" value={fmtGbp(data.ddRevenue.confirmedThisWeekGbp)} icon={CreditCard} accent="green"
                      wow={{ current: data.ddRevenue.confirmedThisWeekGbp, prev: data.ddRevenue.confirmedPrevWeekGbp }}
                      sub={`${fmt(data.ddRevenue.paymentsConfirmedThisWeek)} payments submitted to bank`}
                      onClick={() => setDrillDown("ddPayments")} />
                    <StatCard title="Paid Out This Week" value={fmtRecordedGbp(data.ddRevenue.paidOutThisWeekGbp)} icon={CheckCircle2} accent="green"
                      sub={`${fmt(data.ddRevenue.paymentsPaidOutThisWeek)} recorded GBP payments`} />
                  </div>
                  {/* DD split: subscription vs joining fees */}
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Subscription DD Confirmed" value={fmtGbp((data.ddRevenue as any).subscriptionConfirmedThisWeekGbp)} icon={CreditCard} accent="blue"
                      sub={`${fmt((data.ddRevenue as any).subscriptionConfirmedThisWeekCount)} monthly DD collections`} />
                    <StatCard title="Joining Fees Confirmed" value={fmtGbp((data.ddRevenue as any).joiningFeeConfirmedThisWeekGbp)} icon={UserPlus} accent="green"
                      sub={`${fmt((data.ddRevenue as any).joiningFeeConfirmedThisWeekCount)} new member joining fees`} />
                  </div>
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Failed Payments" value={fmt(data.ddRevenue.failedPaymentsThisWeek)} icon={AlertCircle}
                      accent={data.ddRevenue.failedPaymentsThisWeek > 0 ? "red" : undefined} sub={`${fmtGbp(data.ddRevenue.failedAmountGbp)} at risk`} />
                    <StatCard title="New Mandates" value={fmt(data.ddRevenue.newMandatesThisWeek)} icon={UserPlus} accent="green" />
                    <StatCard title="Cancelled Mandates" value={fmt(data.ddRevenue.cancelledMandatesThisWeek)} accent={data.ddRevenue.cancelledMandatesThisWeek > 0 ? "red" : undefined} />
                    <StatCard title="Agents w/ Consecutive Failures" value={fmt(data.ddRevenue.agentsWithConsecutiveFailures)} icon={AlertCircle}
                      accent={data.ddRevenue.agentsWithConsecutiveFailures > 0 ? "amber" : undefined} link="/crm/memberships" />
                  </div>
                  <div className="flex items-center justify-between bg-muted/50 rounded-lg p-3 max-sm:flex-col max-sm:items-start">
                    <div className="text-sm">
                      <span className="font-medium">Reconcile Unlinked Subscriptions</span>
                      <p className="text-muted-foreground text-xs mt-0.5">Scans all active agents with no linked GC subscription and auto-links any found in GoCardless by email.</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => reconcileMutation.mutate()} disabled={reconcileMutation.isPending}>
                      {reconcileMutation.isPending ? "Scanning..." : "Run Reconciliation"}
                    </Button>
                  </div>
                  <div className="flex items-center justify-between bg-muted/50 rounded-lg p-3 max-sm:flex-col max-sm:items-start">
                    <div className="text-sm">
                      <span className="font-medium">Mandate Status Sync</span>
                      {mandateSummaryQ.data && (
                        <span className="text-muted-foreground ml-2 text-xs">
                          {mandateSummaryQ.data.total} mandates — {mandateSummaryQ.data.active} active · {mandateSummaryQ.data.pending} pending · {mandateSummaryQ.data.cancelled} cancelled · {mandateSummaryQ.data.failed} failed
                        </span>
                      )}
                    </div>
                    <Button size="sm" variant="outline" onClick={() => mandateSyncMutation.mutate()} disabled={mandateSyncMutation.isPending}>
                      {mandateSyncMutation.isPending ? "Syncing..." : "Sync Mandates from GoCardless"}
                    </Button>
                  </div>
                  <div className="bg-muted/50 rounded-lg p-3 text-xs text-muted-foreground">
                    <strong>Confirmed vs recorded Paid Out:</strong> "Confirmed" records submission for collection. "Paid Out" here uses saved GBP paid-out events, not a live provider balance or bank reconciliation. Timing and incomplete local history can make these differ.
                  </div>
                </TabsContent>

                {/* ── BOOKINGS TAB ── */}
                <TabsContent value="bookings" className="space-y-6">
                  <SectionHeader title="Bookings & Pipeline" icon={BookOpen} />
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="New Bookings" value={fmt(data.bookings.newBookingsThisWeek)} icon={BookOpen} accent="blue"
                      wow={{ current: data.bookings.newBookingsThisWeek, prev: data.bookings.newBookingsPrevWeek }} />
                    <StatCard title="Pipeline Moves" value={fmt(data.bookings.pipelineMovesThisWeek)} icon={ArrowRight} sub="Bookings moved between stages" />
                    <StatCard title="Amendments (New)" value={fmt(data.bookings.amendmentsThisWeek)} icon={FileEdit}
                      accent={data.bookings.amendmentsThisWeek > 0 ? "amber" : undefined}
                      onClick={() => setDrillDown("amendments")} />
                    <StatCard title="Amendments Actioned" value={fmt(data.bookings.amendmentsActionedThisWeek)} icon={CheckCircle2} accent="green" />
                  </div>
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Refunds (New)" value={fmt(data.bookings.refundsThisWeek)} icon={RotateCcw}
                      accent={data.bookings.refundsThisWeek > 0 ? "amber" : undefined}
                      onClick={() => setDrillDown("refunds")} />
                    <StatCard title="Flight Requests (New)" value={fmt(data.bookings.flightRequestsThisWeek)} />
                    <StatCard title="Flight Requests (Pending)" value={fmt(data.bookings.flightRequestsPending)}
                      accent={data.bookings.flightRequestsPending > 0 ? "amber" : undefined}
                      onClick={() => setDrillDown("flightTicketing")} />
                  </div>

                  {data.bookings.refundsByStage.length > 0 && (
                    <Card className="portal-panel min-w-0">
                      <CardHeader className="pb-3">
                        <CardTitle className="text-sm font-semibold flex items-center justify-between max-sm:flex-col max-sm:items-start">
                          <span className="flex items-center gap-2"><RotateCcw size={14} />Open Refunds by Stage</span>
                          <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => setDrillDown("refunds")}>
                            View All <ArrowRight size={12} className="ml-1" />
                          </Button>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                          {data.bookings.refundsByStage.map((r) => (
                            <div key={r.stage} className="flex items-center gap-1.5 bg-muted rounded-full px-3 py-1 text-xs">
                              <span className="font-medium">{r.stage}</span>
                              <Badge variant="secondary" className="text-xs h-4 px-1.5">{r.count}</Badge>
                            </div>
                          ))}
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  {data.bookings.pipelineStageDistribution.length > 0 && (
                    <Card className="portal-panel min-w-0">
                      <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Current Pipeline Distribution</CardTitle></CardHeader>
                      <CardContent>
                        <div className="space-y-3">
                          {data.bookings.pipelineStageDistribution.map((s) => {
                            const total = data.bookings.pipelineStageDistribution.reduce((a, b) => a + b.count, 0);
                            const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
                            const stageColors: Record<string, string> = {
                              "New Booking": "bg-blue-400", "Added to PTS": "bg-emerald-400",
                              "Commission Claimable": "bg-amber-400", "Commission Claimed": "bg-purple-400",
                              "Urgent": "bg-rose-500", "Query": "bg-orange-400", "Cancelled": "bg-gray-400",
                            };
                            const barColor = stageColors[s.stage] ?? "bg-[#70FFE8]";
                            return (
                              <div key={s.stage} className="flex items-center gap-3">
                                <div className="w-40 text-sm font-medium truncate">{STAGE_LABELS[s.stage] ?? s.stage}</div>
                                <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                                  <div className={`h-full ${barColor} rounded-full transition-all`} style={{ width: `${pct}%` }} />
                                </div>
                                <div className="text-sm font-semibold w-16 text-right">
                                  {s.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  {data.bookings.pipelineDwellTime && data.bookings.pipelineDwellTime.length > 0 && (
                    <Card className="portal-panel min-w-0">
                      <CardHeader className="pb-3">
                        <CardTitle className="text-sm font-semibold flex items-center gap-2">
                          <Timer size={14} />Average Days Files Sit in Each Stage
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="portal-table-scroll min-w-0"><Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Pipeline Stage</TableHead>
                              <TableHead className="text-right">Avg Days</TableHead>
                              <TableHead className="text-right">Bookings Counted</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.bookings.pipelineDwellTime.sort((a, b) => b.avgDays - a.avgDays).map((row) => (
                              <TableRow key={row.stage}>
                                <TableCell className="font-medium">{STAGE_LABELS[row.stage] ?? row.stage}</TableCell>
                                <TableCell className="text-right">
                                  <span className={`font-semibold ${row.avgDays > 14 ? "text-rose-600" : row.avgDays > 7 ? "text-amber-600" : "text-emerald-600"}`}>
                                    {row.avgDays}d
                                  </span>
                                </TableCell>
                                <TableCell className="text-right text-muted-foreground">{row.bookingCount}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table></div>
                        <p className="text-xs text-muted-foreground mt-3">Avg time from entering a stage to moving to the next. Red = &gt;14 days, Amber = &gt;7 days.</p>
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>

                {/* ── FINANCIALS TAB ── */}
                <TabsContent value="financials" className="space-y-6">
                  <SectionHeader title="Financials" icon={PoundSterling} />
                  <RecordedFinanceNote metadata={data.financials.recordedFinance} />
                  {/* Income after VAT — prominent top card spanning full width */}
                  <div className="min-w-0 grid grid-cols-1 gap-4">
                    <FinancialsIncomeCard income={data.financials.incomeAfterVat} periodLabel="This Week" />
                    <PtsFileIncome reportingFrom={weekStartStr} weekly compact />
                  </div>
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="JLT Revenue (Remittance)" value={fmtRecordedGbp(data.financials.jltRevenueThisWeek)} icon={PoundSterling} accent="green"
                      wow={recordedComparison(data.financials.jltRevenueThisWeek, data.financials.jltRevenuePrevWeek)} sub="Actual retained GBP share from PTS" />
                    <StatCard title="Agent Payouts" value={fmtGbp(data.financials.agentPayoutsThisWeek)} icon={PoundSterling} accent="blue" sub="80% agent share from PTS remittance" />
                    <StatCard title="Commission Claims (New)" value={fmt(data.financials.commissionClaimsThisWeek)}
                      sub={`${fmtGbp(data.financials.commissionClaimsGrossThisWeek)} gross`} link="/commissions" />
                    <StatCard title="Commissions Paid" value={fmt(data.financials.commissionClaimsPaidThisWeek)} icon={CheckCircle2} accent="green"
                      sub={`${fmtGbp(data.financials.commissionClaimsPaidGrossThisWeek)} from expected commission`} />
                  </div>
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="Reimbursements Paid" value={fmt(data.financials.reimbursementsPaidThisWeek)} icon={CheckCircle2} accent="green"
                      sub={`${fmtGbp(data.financials.reimbursementsPaidTotalThisWeek)} total`} />
                    <StatCard title="Reimbursements Scheduled" value={fmt(data.financials.reimbursementsScheduledCount)} icon={Clock}
                      accent={data.financials.reimbursementsScheduledCount > 0 ? "blue" : undefined}
                      sub={`${fmtGbp(data.financials.reimbursementsScheduledTotal)} scheduled`}
                      onClick={() => setDrillDown("reimbursements")} />
                    <StatCard title="Reimbursements Pending" value={fmt(data.financials.reimbursementsPendingCount)} icon={Clock}
                      accent={data.financials.reimbursementsPendingCount > 0 ? "amber" : undefined}
                      sub={`${fmtGbp(data.financials.reimbursementsPendingTotal)} outstanding`}
                      onClick={() => setDrillDown("reimbursements")} />
                  </div>
                </TabsContent>

                {/* ── RECRUITMENT TAB ── */}
                <TabsContent value="recruitment" className="space-y-6">
                  <SectionHeader title="Recruitment Pipeline" icon={UserPlus} />
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-4 gap-4">
                    <StatCard title="New Prospects" value={fmt(data.recruitment.newProspectsThisWeek)} icon={UserPlus} accent="blue"
                      wow={{ current: data.recruitment.newProspectsThisWeek, prev: data.recruitment.newProspectsPrevWeek }} />
                    <StatCard title="Won in Recruitment" value={fmt(data.recruitment.wonProspectsThisWeek)} icon={CheckCircle2} accent="green"
                      sub={`${fmt(data.recruitment.wonProspectsThisWeek)} CRM conversion${data.recruitment.wonProspectsThisWeek === 1 ? "" : "s"}${data.recruitment.directJoinersThisWeek ? ` • ${fmt(data.recruitment.directJoinersThisWeek)} direct join${data.recruitment.directJoinersThisWeek === 1 ? "" : "s"}` : ""}`} />
                    <StatCard title="Stage Moves" value={fmt(data.recruitment.stageMovesThisWeek)} sub="Prospects moved through funnel" />
                  </div>
                  {data.recruitment.funnel.length > 0 && (
                    <Card className="portal-panel min-w-0">
                      <CardHeader className="pb-3">
                        <CardTitle className="text-sm font-semibold flex items-center justify-between max-sm:flex-col max-sm:items-start">
                          Current Recruitment Funnel
                          <Link href="/crm/recruitment">
                            <Button variant="ghost" size="sm" className="text-xs h-7">View Pipeline <ArrowRight size={12} className="ml-1" /></Button>
                          </Link>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="space-y-3">
                          {data.recruitment.funnel.sort((a, b) => b.count - a.count).map((s) => {
                            const total = data.recruitment.funnel.reduce((acc, r) => acc + r.count, 0);
                            const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
                            return (
                              <div key={s.stage} className="flex items-center gap-3">
                                <div className="w-44 text-sm font-medium truncate">{RECRUITMENT_STAGE_LABELS[s.stage] ?? s.stage}</div>
                                <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                                  <div className="h-full bg-[#E6F4F1] rounded-full transition-all" style={{ width: `${pct}%` }} />
                                </div>
                                <div className="text-sm font-semibold w-16 text-right">
                                  {s.count} <span className="text-muted-foreground font-normal text-xs">({pct}%)</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>

                {/* ── STAFF TAB ── */}
                <TabsContent value="staff" className="space-y-6">
                  <SectionHeader title="Staff Productivity" icon={Activity} />
                  <p className="text-sm text-muted-foreground -mt-2">Actions recorded for each team member during the selected week.</p>
                  <div className="grid items-start gap-5 2xl:grid-cols-[minmax(0,1fr)_minmax(280px,1fr)]">
                    <div className="min-w-0">
                  <section className="space-y-4" aria-label="Outstanding booking mention tasks">
                    <div className="flex flex-wrap items-end justify-between gap-3 max-sm:flex-col max-sm:items-start">
                      <div>
                        <h3 className="text-base font-semibold">Outstanding Admin Tasks</h3>
                        <p className="text-xs text-muted-foreground">Live booking-note action tasks. Open means not yet acknowledged.</p>
                      </div>
                      <Link href="/admin/tasks">
                        <Button variant="outline" size="sm" className="gap-1.5">Open Tasks <ArrowRight size={13} /></Button>
                      </Link>
                    </div>
                    <div className="min-w-0 grid grid-cols-1 gap-3 md:grid-cols-4">
                      <StatCard title="Outstanding" value={fmt(mentionTaskOversight?.summary.outstanding ?? 0)} icon={CheckSquare}
                        accent={(mentionTaskOversight?.summary.outstanding ?? 0) > 0 ? "amber" : "green"} />
                      <StatCard title="Unacknowledged" value={fmt(mentionTaskOversight?.summary.unacknowledged ?? 0)} icon={AlertCircle}
                        accent={(mentionTaskOversight?.summary.unacknowledged ?? 0) > 0 ? "amber" : "green"} sub="Still open" />
                      <StatCard title="In Progress" value={fmt(mentionTaskOversight?.summary.inProgress ?? 0)} icon={Clock}
                        accent={(mentionTaskOversight?.summary.inProgress ?? 0) > 0 ? "blue" : undefined} sub="Acknowledged" />
                      <StatCard title="Overdue" value={fmt(mentionTaskOversight?.summary.overdue ?? 0)} icon={AlertCircle}
                        accent={(mentionTaskOversight?.summary.overdue ?? 0) > 0 ? "red" : "green"} />
                    </div>
                    {(mentionTaskOversight?.byAssignee.length ?? 0) > 0 && (
                      <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                        {mentionTaskOversight!.byAssignee.map((admin) => (
                          <div key={admin.adminId} className="rounded-lg border bg-card px-3 py-2 text-xs">
                            <span className="font-semibold">{admin.adminName}</span>
                            <span className="ml-2 text-muted-foreground">{admin.open} open · {admin.inProgress} in progress</span>
                            {admin.overdue > 0 && <Badge variant="outline" className="ml-2 border-rose-200 bg-rose-50 text-rose-700">{admin.overdue} overdue</Badge>}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                      {([
                        ["all", "All outstanding"],
                        ["open", "Unacknowledged"],
                        ["in_progress", "In progress"],
                        ["overdue", "Overdue"],
                      ] as const).map(([filter, label]) => (
                        <Button
                          key={filter}
                          size="sm"
                          variant={mentionTaskFilter === filter ? "default" : "outline"}
                          className={mentionTaskFilter === filter ? "bg-[#1a8a78] hover:bg-[#147061]" : ""}
                          onClick={() => setMentionTaskFilter(filter)}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                    <Card className="portal-panel min-w-0">
                      <CardContent className="portal-table-scroll p-0 overflow-x-auto">
                        {filteredMentionTasks.length === 0 ? (
                          <p className="px-4 py-6 text-center text-sm text-muted-foreground">No outstanding booking-note tasks match this view.</p>
                        ) : (
                          <div className="portal-table-scroll min-w-0"><Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Booking</TableHead>
                                <TableHead>Requested action</TableHead>
                                <TableHead>Owner</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Due / age</TableHead>
                                <TableHead>Last activity</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {filteredMentionTasks.map((task) => (
                                <TableRow key={task.id}>
                                  <TableCell>
                                    {task.linkedId ? (
                                      <Link href={`/bookings/${task.linkedId}`} className="font-medium text-[#1a8a78] hover:underline">
                                        {task.bookingClientName ?? `Booking #${task.linkedId}`}
                                      </Link>
                                    ) : "—"}
                                  </TableCell>
                                  <TableCell className="max-w-[20rem]">
                                    <p className="line-clamp-2 text-sm font-medium">{task.title}</p>
                                  </TableCell>
                                  <TableCell>{task.assigneeName}</TableCell>
                                  <TableCell>
                                    <Badge variant="outline" className={task.status === "open" ? "border-amber-200 bg-amber-50 text-amber-800" : "border-blue-200 bg-blue-50 text-blue-700"}>
                                      {task.status === "open" ? "Unacknowledged" : "In progress"}
                                    </Badge>
                                    {task.priority === "urgent" && <Badge variant="outline" className="ml-1 border-rose-200 bg-rose-50 text-rose-700">Urgent</Badge>}
                                  </TableCell>
                                  <TableCell>
                                    <span className={task.isOverdue ? "font-semibold text-rose-700" : "text-muted-foreground"}>
                                      {task.dueDate ? new Date(task.dueDate).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : `${task.ageDays}d old`}
                                    </span>
                                  </TableCell>
                                  <TableCell className="text-muted-foreground">
                                    {new Date(task.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table></div>
                        )}
                      </CardContent>
                    </Card>
                  </section>
                    </div>
                    <aside className="min-w-0" aria-label="Selected-week staff activity">
                  {data.staffProductivity.length === 0 ? (
                    <div className="text-center py-12 text-muted-foreground text-sm">No staff activity recorded for this week.</div>
                  ) : (
                    <Card className="portal-panel min-w-0">
                      <CardContent className="portal-table-scroll p-0 overflow-x-auto">
                        <div className="portal-table-scroll min-w-0"><Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Team Member</TableHead>
                              <TableHead className="text-right">Pipeline Moves</TableHead>
                              <TableHead className="text-right">Tasks Done</TableHead>
                              <TableHead className="text-right">Tasks Created</TableHead>
                              <TableHead className="text-right">Amendments</TableHead>
                              <TableHead className="text-right">Comm. Paid</TableHead>
                              <TableHead className="text-right">Reimb. Paid</TableHead>
                              <TableHead className="text-right">Reimb. Sched.</TableHead>
                              <TableHead className="text-right">Status Changes</TableHead>
                              <TableHead className="text-right">Notes Written</TableHead>
                              <TableHead className="text-right">Messages Sent</TableHead>
                              <TableHead className="text-right">Agent Replies</TableHead>
                              <TableHead className="text-right">Recruitment</TableHead>
                              <TableHead className="text-right">Flights Ticketed</TableHead>
                              <TableHead className="text-right">Flight Actions</TableHead>
                              <TableHead className="text-right font-semibold bg-muted/50">Total</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.staffProductivity.map((s: any, idx: number) => (
                              <TableRow key={s.adminId} className={idx === 0 ? "bg-[#70FFE8]/5" : ""}>
                                <TableCell>
                                  <div className="flex items-center gap-2">
                                    {idx === 0 && <span className="text-[10px] font-bold text-[#1a8a78] bg-[#E6F4F1]/20 px-1.5 py-0.5 rounded">TOP</span>}
                                    {s.adminName}
                                    {s.role === "super_admin" && <Badge variant="secondary" className="text-[10px]">Super</Badge>}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">{s.pipelineMoves || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.tasksCompleted || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.tasksCreated || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.amendmentsActioned || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">
                                  {s.commissionsPaid ? <span title={`£${s.commissionsTotal} gross`}>{s.commissionsPaid}</span> : <span className="text-muted-foreground">—</span>}
                                </TableCell>
                                <TableCell className="text-right">
                                  {s.reimbursementsPaid ? <span title={`£${s.reimbursementsTotal} paid`}>{s.reimbursementsPaid}</span> : <span className="text-muted-foreground">—</span>}
                                </TableCell>
                                <TableCell className="text-right">{s.reimbursementsScheduled || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.statusChanges || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.bookingNotes || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.sharedMessagesSent || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.agentRepliesReceived || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.recruitmentMoves || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.flightsTicketed || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right">{s.flightActions || <span className="text-muted-foreground">—</span>}</TableCell>
                                <TableCell className="text-right font-bold text-foreground bg-muted/50">{s.totalActions}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table></div>
                      </CardContent>
                    </Card>
                  )}
                  <div className="text-xs text-muted-foreground bg-muted/50 rounded-lg p-3">
                    <strong>What's counted:</strong> Pipeline moves, tasks completed, tasks created, amendments actioned, commission claims marked paid, reimbursements marked paid, reimbursements scheduled, agent status changes, booking notes/messages written, recruitment stage moves, and flight request actions. <strong>Messages Sent</strong> counts agent-visible messages written by that staff member. <strong>Agent Replies</strong> counts agent messages attributed to the most recent staff member who messaged that booking. “Flights Ticketed” is the subset of flight actions that completed ticketing.
                  </div>
                    </aside>
                  </div>
                </TabsContent>

                {/* ── COMMUNICATIONS TAB ── */}
                <TabsContent value="comms" className="space-y-6">
                  <SectionHeader title="Communications" icon={Mail} />
                  {data.communications ? (
                    <>
                      <div className="min-w-0 grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-4">
                        <StatCard title="Emails Sent (Total)" value={fmt(data.communications.emailsSentThisWeek)} icon={Mail} accent="blue"
                          wow={{ current: data.communications.emailsSentThisWeek, prev: data.communications.emailsSentPrevWeek }} />
                        <StatCard title="Portal Messages Sent" value={fmt(data.communications.sharedMessagesSentThisWeek)} icon={MessageSquare} accent="blue"
                          wow={{ current: data.communications.sharedMessagesSentThisWeek, prev: data.communications.sharedMessagesSentPrevWeek }} />
                        <StatCard title="Agent Replies" value={fmt(data.communications.agentRepliesThisWeek)} icon={MessageSquare} accent="green"
                          wow={{ current: data.communications.agentRepliesThisWeek, prev: data.communications.agentRepliesPrevWeek }} />
                        <StatCard title="Campaign Emails" value={fmt(data.communications.campaignEmailsThisWeek)} sub="Via Resend API" />
                        <StatCard title="Campaign Open Rate" value={`${data.communications.campaignOpenRate}%`}
                          accent={data.communications.campaignOpenRate >= 30 ? "green" : data.communications.campaignOpenRate >= 15 ? "amber" : "red"} />
                        <StatCard title="Campaign Bounce Rate" value={`${data.communications.campaignBounceRate}%`}
                          accent={data.communications.campaignBounceRate > 5 ? "red" : undefined} />
                      </div>
                      {data.communications.campaignsSentThisWeek.length > 0 && (
                        <Card className="portal-panel min-w-0">
                          <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Campaigns Sent This Week</CardTitle></CardHeader>
                          <CardContent>
                            <div className="portal-table-scroll min-w-0"><Table>
                              <TableHeader><TableRow>
                                <TableHead>Campaign Name</TableHead><TableHead>Audience</TableHead>
                                <TableHead className="text-right">Recipients</TableHead><TableHead>Sent By</TableHead><TableHead>Sent At</TableHead>
                              </TableRow></TableHeader>
                              <TableBody>
                                {data.communications.campaignsSentThisWeek.map((c: any) => (
                                  <TableRow key={c.id}>
                                    <TableCell className="font-medium">{c.name}</TableCell>
                                    <TableCell><Badge variant="outline" className="capitalize">{c.audienceType}</Badge></TableCell>
                                    <TableCell className="text-right">{c.totalRecipients ?? "—"}</TableCell>
                                    <TableCell>{c.sentByName ?? "—"}</TableCell>
                                    <TableCell className="text-muted-foreground text-xs">
                                      {c.sentAt ? new Date(c.sentAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table></div>
                          </CardContent>
                        </Card>
                      )}
                      {data.communications.emailTypeBreakdown.length > 0 && (
                        <Card className="portal-panel min-w-0">
                          <CardHeader className="pb-3"><CardTitle className="text-sm font-semibold">Email Volume by Type</CardTitle></CardHeader>
                          <CardContent>
                            <div className="space-y-2">
                              {data.communications.emailTypeBreakdown.map((e: any) => {
                                const maxCount = Math.max(...data.communications!.emailTypeBreakdown.map((x: any) => x.count));
                                const pct = maxCount > 0 ? Math.round((e.count / maxCount) * 100) : 0;
                                return (
                                  <div key={e.triggerKey} className="flex items-center gap-3">
                                    <div className="w-48 text-xs font-mono text-muted-foreground truncate">{e.triggerKey}</div>
                                    <div className="flex-1 bg-muted rounded-full h-1.5 overflow-hidden">
                                      <div className="h-full bg-[#E6F4F1] rounded-full" style={{ width: `${pct}%` }} />
                                    </div>
                                    <div className="text-sm font-semibold w-10 text-right">{e.count}</div>
                                  </div>
                                );
                              })}
                            </div>
                          </CardContent>
                        </Card>
                      )}
                    </>
                  ) : (
                    <div className="text-center py-8 text-muted-foreground text-sm">No communications data available.</div>
                  )}
                </TabsContent>

                {/* ── MARGINS TAB ── */}
                <TabsContent value="margin">
                  <CommissionMarginTab />
                </TabsContent>

                {/* ── DISCOUNT CODES TAB (monthly) ── */}
                <TabsContent value="discount-codes">
                  <DiscountCodesTab />
                </TabsContent>
              </Tabs>

              {/* Drill-down dialog */}
              <DrillDownDialog type={drillDown} weekStart={weekStartStr} onClose={() => setDrillDown(null)} />

              {/* GC Reconciliation results dialog */}
              <Dialog open={showReconcileDialog} onOpenChange={setShowReconcileDialog}>
                <DialogContent className="w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain sm:max-w-2xl">
                  <DialogHeader>
                    <DialogTitle>GoCardless Reconciliation Results</DialogTitle>
                  </DialogHeader>
                  {reconcileResults && (
                    <div className="space-y-4">
                      <div className="portal-form-grid min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="bg-green-50 dark:bg-green-950/30 rounded-lg p-3 text-center">
                          <div className="text-2xl font-bold text-green-600">{reconcileResults.linked}</div>
                          <div className="text-xs text-muted-foreground mt-1">Linked</div>
                        </div>
                        <div className="bg-muted/50 rounded-lg p-3 text-center">
                          <div className="text-2xl font-bold">{reconcileResults.notFound}</div>
                          <div className="text-xs text-muted-foreground mt-1">Not in GC</div>
                        </div>
                        <div className="bg-red-50 dark:bg-red-950/30 rounded-lg p-3 text-center">
                          <div className="text-2xl font-bold text-red-500">{reconcileResults.errors}</div>
                          <div className="text-xs text-muted-foreground mt-1">Errors</div>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">{reconcileResults.totalChecked} active agents checked — {reconcileResults.linked} subscription(s) newly linked.</p>
                      {reconcileResults.linked > 0 && (
                        <div>
                          <p className="text-sm font-medium mb-2">Newly linked:</p>
                          <div className="portal-table-scroll min-w-0"><Table>
                            <TableHeader><TableRow>
                              <TableHead>Agent</TableHead>
                              <TableHead>Email</TableHead>
                              <TableHead>Subscription ID</TableHead>
                            </TableRow></TableHeader>
                            <TableBody>
                              {reconcileResults.results.filter(r => r.status === 'linked').map((r, i) => (
                                <TableRow key={i}>
                                  <TableCell className="font-medium">{r.name}</TableCell>
                                  <TableCell className="text-muted-foreground text-xs">{r.email}</TableCell>
                                  <TableCell className="font-mono text-xs">{r.subscriptionId}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table></div>
                        </div>
                      )}
                      {reconcileResults.errors > 0 && (
                        <div>
                          <p className="text-sm font-medium mb-2 text-red-500">Errors:</p>
                          <div className="space-y-1">
                            {reconcileResults.results.filter(r => r.status === 'error').map((r, i) => (
                              <div key={i} className="text-xs bg-red-50 dark:bg-red-950/30 rounded p-2">
                                <span className="font-medium">{r.name}</span> — {r.error}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </DialogContent>
              </Dialog>
            </>
          )}
        </>
      )}
        </div>
      </div>
    </div>
  );
}
