import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { FileSpreadsheet, FileText, TrendingUp, BarChart3, AlertTriangle, Download } from "lucide-react";
import { format, startOfMonth, subMonths } from "date-fns";
import { useMemo } from "react";

export default function AdminReports() {
  const [agentId, setAgentId] = useState<string>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const { data: agents = [] } = trpc.users.listAgents.useQuery();

  const { data: bookings = [], isLoading, refetch } = trpc.reports.bookings.useQuery({
    agentId: agentId !== "all" ? Number(agentId) : undefined,
    fromDate: fromDate ? new Date(fromDate) : undefined,
    toDate: toDate ? new Date(toDate) : undefined,
  });

  const downloadCSV = () => {
    if (bookings.length === 0) { toast.error("No data to export"); return; }
    const headers = ["ID", "Client Name", "Agent", "Booked Date", "Departure Date", "Destination", "Passengers", "Nights", "Topdog Ref", "PTS Ref", "Stage", "Expected Commission", "Reimbursements", "Created At"];
    const rows = bookings.map((b) => [
      b.id,
      `"${b.clientName}"`,
      `"${(b as any).agentName ?? ''}"`,
      (b as any).bookedDate ? format(new Date((b as any).bookedDate), "dd/MM/yyyy") : "",
      format(new Date(b.departureDate), "dd/MM/yyyy"),
      `"${(b as any).destination ?? ''}"`,
      (b as any).passengers ?? "",
      (b as any).numberOfNights ?? "",
      b.topdogRef ?? "",
      b.ptsRef ?? "",
      `"${b.currentStage}"`,
      b.expectedCommission ?? "",
      b.reimbursementsRequired ? "Yes" : "No",
      format(new Date(b.createdAt), "dd/MM/yyyy"),
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jlt-bookings-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("CSV downloaded");
  };

  const downloadExcel = () => {
    if (bookings.length === 0) { toast.error("No data to export"); return; }
    // Build a simple HTML table that Excel can open
    const headers = ["ID", "Client Name", "Agent", "Booked Date", "Departure Date", "Destination", "Passengers", "Nights", "Topdog Ref", "PTS Ref", "Stage", "Expected Commission (£)", "Reimbursements", "Created At"];
    const rows = bookings.map((b) => [
      b.id,
      b.clientName,
      (b as any).agentName ?? "",
      (b as any).bookedDate ? format(new Date((b as any).bookedDate), "dd/MM/yyyy") : "",
      format(new Date(b.departureDate), "dd/MM/yyyy"),
      (b as any).destination ?? "",
      (b as any).passengers ?? "",
      (b as any).numberOfNights ?? "",
      b.topdogRef ?? "",
      b.ptsRef ?? "",
      b.currentStage,
      b.expectedCommission ?? "",
      b.reimbursementsRequired ? "Yes" : "No",
      format(new Date(b.createdAt), "dd/MM/yyyy"),
    ]);
    const tableHtml = `<table><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;
    const blob = new Blob([tableHtml], { type: "application/vnd.ms-excel" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jlt-bookings-${format(new Date(), "yyyy-MM-dd")}.xls`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Excel file downloaded");
  };

  // Analytics calculations
  const allBookings = bookings;

  // Bookings per month (last 6 months)
  const monthlyData = useMemo(() => {
    const months = Array.from({ length: 6 }, (_, i) => subMonths(new Date(), 5 - i));
    return months.map((m) => {
      const label = format(m, "MMM yy");
      const count = allBookings.filter((b) => {
        const d = new Date(b.createdAt);
        return d.getMonth() === m.getMonth() && d.getFullYear() === m.getFullYear();
      }).length;
      return { label, count };
    });
  }, [allBookings]);

  const maxMonthly = Math.max(...monthlyData.map((m) => m.count), 1);

  // Commission by agent
  const agentCommission = useMemo(() => {
    const map: Record<string, { name: string; total: number; count: number }> = {};
    for (const b of allBookings) {
      const name = (b as any).agentName ?? "Unknown";
      if (!map[name]) map[name] = { name, total: 0, count: 0 };
      map[name].total += Number(b.expectedCommission ?? 0);
      map[name].count += 1;
    }
    return Object.values(map).sort((a, b) => b.total - a.total).slice(0, 8);
  }, [allBookings]);

  const maxCommission = Math.max(...agentCommission.map((a) => a.total), 1);

  const totalCommission = allBookings.reduce((s, b) => s + Number(b.expectedCommission ?? 0), 0);

  return (
    <div className="portal-page portal-v2-page space-y-5">
      <div className="portal-page-header flex-col items-start gap-1">
        <h1 className="text-2xl font-bold">Reports</h1>
        <p className="text-sm text-muted-foreground">Filter and export booking data</p>
      </div>

      <div className="portal-v2-workspace grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <aside className="portal-v2-rail min-w-0 min-[1100px]:order-2" aria-label="Report filters">
      {/* Filters */}
      <Card className="portal-panel min-w-0">
        <CardHeader><CardTitle className="text-base">Filters</CardTitle></CardHeader>
        <CardContent>
          <div className="portal-form-grid grid-cols-1 min-w-0 grid sm:grid-cols-3 lg:grid-cols-1 gap-4">
            <div className="space-y-2">
              <Label>Agent</Label>
              <Select value={agentId} onValueChange={setAgentId}>
                <SelectTrigger>
                  <SelectValue placeholder="All agents" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Agents</SelectItem>
                  {agents.map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>From Date</Label>
              <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>To Date</Label>
              <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>

        </aside>
        <div className="portal-v2-main min-w-0 space-y-5 min-[1100px]:order-1" aria-label="Booking report and analysis">
      {/* Results */}
      <Card className="portal-panel min-w-0">
        <CardHeader className="flex flex-row items-center justify-between pb-3 max-sm:flex-col max-sm:items-start">
          <CardTitle className="text-base">
            Results <span className="text-muted-foreground font-normal text-sm">({bookings.length} bookings)</span>
          </CardTitle>
          <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center">
            <Button variant="outline" size="sm" onClick={downloadCSV} className="gap-2">
              <FileText size={14} />CSV
            </Button>
            <Button variant="outline" size="sm" onClick={downloadExcel} className="gap-2">
              <FileSpreadsheet size={14} />Excel
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: '#70FFE8' }} />
            </div>
          ) : (
            <div className="portal-table-scroll overflow-x-auto">
              <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[740px] text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="pb-3 font-semibold text-muted-foreground">Client</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Agent</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Departure</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Stage</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Commission</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {bookings.map((b) => (
                    <tr key={b.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 font-medium">{b.clientName}</td>
                      <td className="py-3 text-muted-foreground">{(b as any).agentName}</td>
                      <td className="py-3 text-muted-foreground">
                        {format(new Date(b.departureDate), "dd MMM yyyy")}
                      </td>
                      <td className="py-3">
                        <span className="text-xs px-2 py-0.5 rounded-full bg-muted">{b.currentStage}</span>
                      </td>
                      <td className="py-3">
                        {b.expectedCommission ? `£${Number(b.expectedCommission).toFixed(2)}` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              {bookings.length === 0 && (
                <p className="text-center py-8 text-muted-foreground">No bookings match the selected filters</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      {/* Analytics Charts */}
      {allBookings.length > 0 && (
        <div className="min-w-0 grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Bookings by month */}
          <Card className="portal-panel min-w-0">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <TrendingUp size={16} className="text-[#70FFE8]" />
                Bookings per Month
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-end gap-2 h-32">
                {monthlyData.map((m) => (
                  <div key={m.label} className="flex-1 flex flex-col items-center gap-1">
                    <span className="text-xs font-semibold text-foreground">{m.count > 0 ? m.count : ''}</span>
                    <div
                      className="w-full rounded-t transition-all"
                      style={{
                        height: `${Math.max((m.count / maxMonthly) * 96, m.count > 0 ? 8 : 2)}px`,
                        background: m.count > 0 ? '#70FFE8' : '#e5e7eb',
                      }}
                    />
                    <span className="text-[10px] text-muted-foreground">{m.label}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Commission by agent */}
          <Card className="portal-panel min-w-0">
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                <BarChart3 size={16} className="text-[#FFC3BC]" />
                Commission by Agent
                <span className="ml-auto text-sm font-normal text-muted-foreground">Total: £{totalCommission.toFixed(2)}</span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2">
                {agentCommission.map((a) => (
                  <div key={a.name} className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground w-24 truncate shrink-0">{a.name}</span>
                    <div className="flex-1 bg-muted rounded-full h-2 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${(a.total / maxCommission) * 100}%`, background: '#FFC3BC' }}
                      />
                    </div>
                    <span className="text-xs font-semibold w-16 text-right">£{a.total.toFixed(0)}</span>
                    <span className="text-[10px] text-muted-foreground w-10 text-right">{a.count} bk</span>
                  </div>
                ))}
                {agentCommission.length === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-4">No commission data</p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

        </div>
      </div>
      {/* Payment Gap Report */}
      <PaymentGapReport />
    </div>
  );
}

function PaymentGapReport() {
  const { data: gaps = [], isLoading, refetch } = trpc.gocardless.paymentGapReport.useQuery();

  const downloadCSV = () => {
    if (!gaps.length) { toast.error("No data to export"); return; }
    const headers = ["Name", "Email", "Status", "Tier", "Monthly Sub", "Date Joined"];
    const rows = gaps.map(g => [
      `"${g.name ?? ''}"`,
      `"${g.email ?? ''}"`,
      g.portalStatus ?? "",
      g.membershipTier ?? "",
      g.monthlySub ?? "",
      g.dateJoined ?? "",
    ]);
    const csv = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `payment-gap-report-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("CSV downloaded");
  };

  return (
    <Card className="portal-panel min-w-0">
      <CardHeader className="flex flex-row items-center justify-between pb-3 max-sm:flex-col max-sm:items-start">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-500" />
            Payment Gap Report
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-1">
            Active and in-notice agents with no GoCardless mandate or subscription. Payment-exempt agents (Duo/Trio secondary members) are excluded.
          </p>
        </div>
        <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center">
          <Button variant="outline" size="sm" onClick={() => refetch()}>Refresh</Button>
          <Button variant="outline" size="sm" onClick={downloadCSV} className="gap-2">
            <Download size={14} />CSV
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2" style={{ borderColor: '#70FFE8' }} />
          </div>
        ) : gaps.length === 0 ? (
          <p className="text-center py-8 text-muted-foreground text-sm">No payment gaps found — all active agents have a payment method set up.</p>
        ) : (
          <div className="portal-table-scroll overflow-x-auto">
            <p className="text-sm font-medium mb-3 text-amber-600">{gaps.length} agent{gaps.length !== 1 ? 's' : ''} with no payment set up</p>
            <div className="portal-table-scroll min-w-0"><table className="w-full min-w-[740px] text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="pb-3 font-semibold text-muted-foreground">Name</th>
                  <th className="pb-3 font-semibold text-muted-foreground">Email</th>
                  <th className="pb-3 font-semibold text-muted-foreground">Status</th>
                  <th className="pb-3 font-semibold text-muted-foreground">Tier</th>
                  <th className="pb-3 font-semibold text-muted-foreground">Monthly Sub</th>
                  <th className="pb-3 font-semibold text-muted-foreground">Date Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {gaps.map(g => (
                  <tr key={g.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 font-medium">{g.name ?? '—'}</td>
                    <td className="py-3 text-muted-foreground">{g.email ?? '—'}</td>
                    <td className="py-3">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${
                        g.portalStatus === 'active' ? 'bg-teal-100 text-teal-800' : 'bg-amber-100 text-amber-800'
                      }`}>{g.portalStatus}</span>
                    </td>
                    <td className="py-3 text-muted-foreground">{g.membershipTier ?? '—'}</td>
                    <td className="py-3 text-muted-foreground">{g.monthlySub ?? '—'}</td>
                    <td className="py-3 text-muted-foreground">{g.dateJoined ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
