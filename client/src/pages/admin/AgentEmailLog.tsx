import { useState, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Mail, Search, Eye, ChevronLeft, ChevronRight, Send, X, CheckCircle, AlertCircle, Users } from "lucide-react";
import { toast } from "sonner";

// Normalise trigger keys that have suffixes (e.g. gc_receipt_PM01XND...)
function normaliseTriggerKey(key: string | null | undefined): string {
  if (!key) return "";
  if (key.startsWith("gc_receipt")) return "gc_receipt";
  if (key.startsWith("gc_payment_failed_strike_")) return "gc_payment_failed";
  if (key.startsWith("campaign")) return "campaign";
  return key;
}

const TRIGGER_LABELS: Record<string, string> = {
  gc_receipt: "Membership Receipt",
  gc_payment_failed: "Payment Failed",
  membership_payment_outbox: "Membership Notifications",
  payment_received: "Client Payment",
  direct: "Direct Message",
  credentials: "Login Credentials",
  password_reset: "Password Reset",
  nudge: "Abandoned Sign-Up Nudge",
  campaign: "Email Campaign",
  weekly_digest: "Weekly Digest",
  event_reminder: "Event Reminder",
  confirmation_reminder: "Confirmation Reminder",
};

const TRIGGER_COLORS: Record<string, string> = {
  gc_receipt: "bg-emerald-100 text-emerald-800",
  gc_payment_failed: "bg-red-100 text-red-800",
  membership_payment_outbox: "bg-slate-100 text-slate-800",
  payment_received: "bg-blue-100 text-blue-800",
  direct: "bg-purple-100 text-purple-800",
  credentials: "bg-amber-100 text-amber-800",
  password_reset: "bg-orange-100 text-orange-800",
  nudge: "bg-cyan-100 text-cyan-800",
  campaign: "bg-indigo-100 text-indigo-800",
  weekly_digest: "bg-teal-100 text-teal-800",
  event_reminder: "bg-violet-100 text-violet-800",
  confirmation_reminder: "bg-pink-100 text-pink-800",
};

const PAGE_SIZE = 50;

export default function AgentEmailLog() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [triggerFilter, setTriggerFilter] = useState<string>("all");
  const [page, setPage] = useState(0);
  const [previewId, setPreviewId] = useState<number | null>(null);

  // Resend state
  const [resendSourceId, setResendSourceId] = useState<number | null>(null);
  const [agentSearch, setAgentSearch] = useState("");
  const [selectedAgentIds, setSelectedAgentIds] = useState<number[]>([]);
  const [resendResult, setResendResult] = useState<{ sent: number; failed: number } | null>(null);

  // Debounce search
  const handleSearchChange = (val: string) => {
    setSearch(val);
    clearTimeout((window as any).__emailLogSearchTimer);
    (window as any).__emailLogSearchTimer = setTimeout(() => {
      setDebouncedSearch(val);
      setPage(0);
    }, 400);
  };

  const queryInput = useMemo(() => ({
    search: debouncedSearch || undefined,
    triggerKey: triggerFilter !== "all" ? triggerFilter : undefined,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  }), [debouncedSearch, triggerFilter, page]);

  const { data, isLoading } = trpc.crm.agentEmailLog.list.useQuery(queryInput);
  const { data: previewData } = trpc.crm.agentEmailLog.getBody.useQuery(
    { id: previewId! },
    { enabled: previewId !== null }
  );
  const { data: resendSourceData } = trpc.crm.agentEmailLog.getBody.useQuery(
    { id: resendSourceId! },
    { enabled: resendSourceId !== null }
  );

  // Agents list for resend dialog
  const { data: agentsList } = trpc.users.listAgents.useQuery(undefined, {
    enabled: resendSourceId !== null,
  });

  const filteredAgents = useMemo(() => {
    if (!agentsList) return [];
    const q = agentSearch.toLowerCase();
    if (!q) return agentsList;
    return agentsList.filter(
      (a) => a.name.toLowerCase().includes(q) || (a.email ?? "").toLowerCase().includes(q)
    );
  }, [agentsList, agentSearch]);

  const resendMutation = trpc.crm.agentEmailLog.resend.useMutation({
    onSuccess: (data) => {
      setResendResult({ sent: data.sent, failed: data.failed });
    },
    onError: (err) => {
      toast.error(`Resend failed: ${err.message}`);
    },
  });

  const handleResendOpen = (emailId: number) => {
    setResendSourceId(emailId);
    setSelectedAgentIds([]);
    setAgentSearch("");
    setResendResult(null);
  };

  const handleResendClose = () => {
    setResendSourceId(null);
    setSelectedAgentIds([]);
    setAgentSearch("");
    setResendResult(null);
  };

  const toggleAgent = (id: number) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleResendConfirm = () => {
    if (!resendSourceId || selectedAgentIds.length === 0) return;
    resendMutation.mutate({
      sourceEmailId: resendSourceId,
      recipientUserIds: selectedAgentIds,
    });
  };

  const totalPages = data ? Math.ceil(data.total / PAGE_SIZE) : 0;
  const [selectedEmailId, setSelectedEmailId] = useState<number | null>(null);
  const selectedEmail = data?.rows.find((row) => row.id === selectedEmailId) ?? data?.rows[0];
  const emailActions = (row: NonNullable<typeof data>["rows"][number]) => (
    <div className="portal-action-row gap-1">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setPreviewId(row.id)}
        className="h-7 px-2"
      >
        <Eye className="h-3.5 w-3.5 mr-1" />
        Preview
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => handleResendOpen(row.id)}
        className="h-7 px-2 text-primary hover:text-primary hover:bg-[#E6F4F1]"
      >
        <Send className="h-3.5 w-3.5 mr-1" />
        Resend
      </Button>
    </div>
  );


  return (
    <div className="portal-page portal-v2-page space-y-5">
      <div className="portal-page-header">
        <div className="p-2 bg-[#E6F4F1] rounded-lg">
          <Mail className="h-6 w-6 text-primary" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl font-bold text-foreground">Agent Email Log</h1>
          <p className="text-sm text-muted-foreground">All emails sent to agents from the portal. Use Resend to forward any email to specific agents.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_20rem] gap-5 items-start">
      <section aria-label="Outbound email queue" className="portal-panel p-4 min-w-0 space-y-4">
      {/* Filters */}
      <div className="border-b border-border pb-4">
          <div className="portal-filters flex-col sm:flex-row items-stretch sm:items-end">
            <div className="relative flex-1 min-w-0 w-full pt-6">
              <label htmlFor="email-log-search" className="absolute top-0 left-0 text-sm font-medium">Search email log</label>
              <Search className="absolute left-3 bottom-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="email-log-search"
                placeholder="Search by email, name or subject..."
                value={search}
                onChange={(e) => handleSearchChange(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="space-y-2 w-full sm:w-auto">
            <label id="email-log-type-label" className="text-sm font-medium">Email type</label>
            <Select value={triggerFilter} onValueChange={(v) => { setTriggerFilter(v); setPage(0); }}>
              <SelectTrigger className="w-full sm:w-[200px]" aria-labelledby="email-log-type-label">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All types</SelectItem>
                {Object.entries(TRIGGER_LABELS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            </div>
          </div>
      </div>

      {/* Table */}
      <Card className="portal-panel">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            {isLoading ? "Loading..." : `${data?.total ?? 0} emails`}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground">Loading...</div>
          ) : !data?.rows.length ? (
            <div className="p-8 text-center text-muted-foreground">
              <Mail className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p>No emails found</p>
            </div>
          ) : (
            <div className="portal-table-scroll">
              <table className="w-full min-w-[900px] text-sm">
                <thead>
                  <tr className="border-b bg-muted/30">
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Recipient</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Subject</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Type</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Status</th>
                    <th className="text-left px-4 py-3 font-medium text-muted-foreground">Sent</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row) => (
                    <tr key={row.id} className="border-b hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-3">
                        <div className="font-medium">{row.toName ?? "—"}</div>
                        <div className="text-xs text-muted-foreground">{row.toEmail}</div>
                      </td>
                      <td className="px-4 py-3 max-w-xs">
                        <span className="line-clamp-1">{row.subject}</span>
                      </td>
                      <td className="px-4 py-3">
                        {row.triggerKey ? (
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${TRIGGER_COLORS[normaliseTriggerKey(row.triggerKey)] ?? "bg-gray-100 text-gray-700"}`}>
                            {TRIGGER_LABELS[normaliseTriggerKey(row.triggerKey)] ?? row.triggerKey}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-xs">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={row.status === "sent" ? "default" : "destructive"}
                          className={row.status === "sent" ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-100" : ""}
                        >
                          {row.status ?? "sent"}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground text-xs whitespace-nowrap">
                        {new Date(row.sentAt).toLocaleString("en-GB", {
                          day: "2-digit", month: "short", year: "numeric",
                          hour: "2-digit", minute: "2-digit",
                        })}
                      </td>
                      <td className="px-4 py-3">
                        <Button variant="outline" size="sm" onClick={() => setSelectedEmailId(row.id)} aria-pressed={selectedEmail?.id === row.id}>Review</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="portal-action-row justify-between px-4 py-3 border-t">
              <span className="text-sm text-muted-foreground">
                Page {page + 1} of {totalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  aria-label="Next page"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      </section>
      <aside aria-label="Email review and resend context" className="portal-panel p-5 space-y-4 min-w-0">
        <div className="border-b border-border pb-3">
          <p className="portal-v2-eyebrow">Selected email</p>
          <h2 className="text-base font-semibold break-words">{selectedEmail?.subject ?? "Select an email"}</h2>
        </div>
        {selectedEmail ? (
          <>
            <dl className="space-y-3 text-sm break-words">
              <div><dt className="text-xs text-muted-foreground">Recipient</dt><dd className="font-medium">{selectedEmail.toName ?? "—"}</dd><dd className="text-muted-foreground">{selectedEmail.toEmail}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Delivery status</dt><dd>{selectedEmail.status ?? "sent"}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Sent</dt><dd>{new Date(selectedEmail.sentAt).toLocaleString("en-GB")}</dd></div>
            </dl>
            {emailActions(selectedEmail)}
          </>
        ) : <p className="text-sm text-muted-foreground">Use Review in the queue to inspect an email.</p>}
        <div className="border-t border-border pt-4 space-y-2">
          <h3 className="text-sm font-semibold">Review before resending</h3>
          <p className="text-xs text-muted-foreground">Preview opens the stored email body. Resend lets you select specific agents before sending that email again.</p>
        </div>
      </aside>
      </div>

      {/* Email Preview Dialog */}
      <Dialog open={previewId !== null} onOpenChange={(open) => !open && setPreviewId(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-3xl max-h-[calc(100dvh-2rem)] overflow-y-auto break-words">
          <DialogHeader>
            <DialogTitle className="text-base">
              {previewData?.subject ?? "Email Preview"}
            </DialogTitle>
            {previewData && (
              <p className="text-sm text-muted-foreground">
                To: {previewData.toName ? `${previewData.toName} <${previewData.toEmail}>` : previewData.toEmail}
                {" · "}
                {new Date(previewData.sentAt).toLocaleString("en-GB")}
              </p>
            )}
          </DialogHeader>
          {previewData?.bodyHtml ? (
            <div
              className="border rounded-lg overflow-hidden mt-2"
              style={{ minHeight: 300 }}
            >
              <iframe
                srcDoc={previewData.bodyHtml}
                title="Email preview"
                className="w-full"
                style={{ height: 500, border: "none" }}
                sandbox="allow-same-origin"
              />
            </div>
          ) : (
            <div className="p-8 text-center text-muted-foreground">No preview available</div>
          )}
        </DialogContent>
      </Dialog>

      {/* Resend Dialog */}
      <Dialog open={resendSourceId !== null} onOpenChange={(open) => !open && handleResendClose()}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-4xl max-h-[calc(100dvh-2rem)] overflow-y-auto flex flex-col break-words">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-5 w-5 text-primary shrink-0" />
              Resend Email to Agents
            </DialogTitle>
            {resendSourceData && (
              <p className="text-sm text-muted-foreground mt-1">
                <span className="font-medium text-foreground">{resendSourceData.subject}</span>
                <br />
                Originally sent to {resendSourceData.toName ?? resendSourceData.toEmail} on{" "}
                {new Date(resendSourceData.sentAt).toLocaleString("en-GB", {
                  day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
                })}
              </p>
            )}
          </DialogHeader>

          {resendResult ? (
            /* Result screen */
            <div className="flex-1 flex flex-col items-center justify-center py-8 gap-4">
              {resendResult.failed === 0 ? (
                <CheckCircle className="h-12 w-12 text-emerald-500" />
              ) : (
                <AlertCircle className="h-12 w-12 text-amber-500" />
              )}
              <div className="text-center">
                <p className="text-lg font-semibold">
                  {resendResult.sent} email{resendResult.sent !== 1 ? "s" : ""} sent successfully
                </p>
                {resendResult.failed > 0 && (
                  <p className="text-sm text-red-600 mt-1">
                    {resendResult.failed} failed to send
                  </p>
                )}
              </div>
              <Button onClick={handleResendClose} className="mt-2">
                Done
              </Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_16rem] gap-4 items-start min-h-0">
              <section aria-label="Recipient directory" className="min-w-0 space-y-3">
                {/* Agent search */}
                <div className="portal-filters relative pt-6 shrink-0">
                  <label htmlFor="email-resend-agent-search" className="absolute top-0 left-0 text-sm font-medium">Search recipients</label>
                  <Search className="absolute left-3 bottom-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="email-resend-agent-search"
                    placeholder="Search agents by name or email..."
                    value={agentSearch}
                    onChange={(e) => setAgentSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>

                {/* Agent list */}
                <div className="flex-1 overflow-y-auto border rounded-lg divide-y min-h-[8rem] max-h-[35dvh]">
                  {!agentsList ? (
                    <div className="p-4 text-center text-muted-foreground text-sm">Loading agents...</div>
                  ) : filteredAgents.length === 0 ? (
                    <div className="p-4 text-center text-muted-foreground text-sm">No agents found</div>
                  ) : (
                    filteredAgents.map((agent) => {
                      const isSelected = selectedAgentIds.includes(agent.id);
                      return (
                        <button
                          key={agent.id}
                          onClick={() => toggleAgent(agent.id)}
                          className={`w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-muted/30 transition-colors ${isSelected ? "bg-[#E6F4F1]" : ""}`}
                        >
                          <div className={`h-4 w-4 rounded border-2 flex-shrink-0 flex items-center justify-center transition-colors ${isSelected ? "bg-primary border-primary" : "border-muted-foreground/40"}`}>
                            {isSelected && (
                              <svg className="h-2.5 w-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                              </svg>
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-sm truncate">{agent.name}</div>
                            <div className="text-xs text-muted-foreground truncate">{agent.email}</div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
              <aside aria-label="Selected resend recipients" className="portal-v2-form-section space-y-3">
                <h3 className="font-semibold text-sm">Send selection</h3>
                <p className="text-xs text-muted-foreground">Only selected agents will receive this email.</p>
                {/* Selected agents chips */}
                {selectedAgentIds.length > 0 && (
                  <div className="portal-action-row gap-2 p-3 bg-[#E6F4F1] rounded-lg border border-[#B6DDD8] shrink-0">
                    <span className="text-xs font-medium text-muted-foreground self-center mr-1">
                      <Users className="h-3.5 w-3.5 inline mr-1" />
                      {selectedAgentIds.length} selected:
                    </span>
                    {selectedAgentIds.map((id) => {
                      const agent = agentsList?.find((a) => a.id === id);
                      if (!agent) return null;
                      return (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1 bg-white border rounded-full px-2.5 py-0.5 text-xs font-medium"
                        >
                          {agent.name}
                          <button
                            onClick={() => toggleAgent(id)}
                            className="ml-0.5 hover:text-red-500 transition-colors"
                            aria-label={`Remove ${agent.name} from recipients`}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

              </aside>
              </div>

              <DialogFooter className="portal-action-row flex-col sm:flex-row items-stretch sm:items-center pt-3 border-t mt-3 shrink-0">
                <Button variant="outline" onClick={handleResendClose}>
                  Cancel
                </Button>
                <Button
                  onClick={handleResendConfirm}
                  disabled={selectedAgentIds.length === 0 || resendMutation.isPending}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 whitespace-normal"
                >
                  {resendMutation.isPending ? (
                    "Sending..."
                  ) : (
                    <>
                      <Send className="h-4 w-4 mr-2" />
                      Send to {selectedAgentIds.length > 0 ? `${selectedAgentIds.length} agent${selectedAgentIds.length !== 1 ? "s" : ""}` : "selected agents"}
                    </>
                  )}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
