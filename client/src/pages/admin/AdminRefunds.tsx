import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Lock, Eye, ExternalLink } from "lucide-react";
import { format } from "date-fns";
import CopyableRef from "@/components/CopyableRef";

const STAGE_COLOURS: Record<string, string> = {
  "New Refund Request": "bg-amber-100 text-amber-800",
  "Acknowledged by Supplier": "bg-blue-100 text-blue-800",
  "Refund Sent to PTS": "bg-purple-100 text-purple-800",
  "Refund Received in JLT": "bg-teal-100 text-teal-800",
  "Refund Processed": "bg-green-100 text-green-800",
};

export default function AdminRefunds() {
  const [selectedRefund, setSelectedRefund] = useState<any | null>(null);
  const { data: refunds = [], isLoading } = trpc.refunds.all.useQuery(undefined, { staleTime: 60000 });
  const { data: selectedBookingRefunds = [] } = trpc.refunds.byBookingAdmin.useQuery(
    { bookingId: selectedRefund?.bookingId ?? 0 },
    { enabled: !!selectedRefund }
  );
  const selectedRefundDetail = selectedRefund
    ? { ...selectedRefund, ...(selectedBookingRefunds.find((refund) => refund.id === selectedRefund.id) ?? {}) }
    : null;

  const pending = refunds.filter((r: any) => r.pipelineStage !== "Refund Processed");
  const processed = refunds.filter((r: any) => r.pipelineStage === "Refund Processed");

  return (
    <div className="portal-page portal-v2-page min-w-0 space-y-6 break-words">
      <div className="portal-page-header min-w-0 flex-wrap flex items-center justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold">Refund Requests</h1>
          <p className="text-sm text-muted-foreground">
            {pending.length} pending · {processed.length} processed
          </p>
        </div>
        <Link href="/refunds/pipeline">
          <Button size="sm" className="gap-2" style={{ background: '#25736F', color: '#FFFFFF' }}>
            <ExternalLink size={14} />
            Refund Pipeline
          </Button>
        </Link>
      </div>

<div className="portal-v2-workspace portal-v2-workspace-single portal-list-full-width refunds-workspace grid items-start gap-6">
<section aria-label="Refund context" className="min-w-0">
  <section className="portal-v2-section rounded-xl border bg-card p-4 flex flex-wrap items-center gap-4">
    <h2 className="text-base font-semibold">Refund workload</h2>
    <dl className="flex flex-wrap gap-6">
      <div><dt className="text-xs text-muted-foreground">Pending</dt><dd className="text-2xl font-semibold">{pending.length}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Processed</dt><dd className="text-2xl font-semibold">{processed.length}</dd></div>
    </dl>
    <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">View a request for its supplier breakdown and protected client bank details. Use the pipeline to manage its stage and assignment.</p>
  </section>
</section>
<main aria-label="Refund request register" className="portal-v2-main min-w-0 space-y-4"><h2 className="text-base font-semibold">Request register</h2>      {isLoading ? (
        <div className="flex justify-center py-12">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2" style={{ borderColor: '#B6DDD8' }} />
        </div>
      ) : refunds.length === 0 ? (
        <Card className="portal-panel">
          <CardContent className="pt-6">
            <p className="text-center py-8 text-muted-foreground">No refund requests yet</p>
          </CardContent>
        </Card>
      ) : (
        <Card className="portal-panel">
          <CardContent className="pt-4">
            <div className="portal-table-scroll portal-panel overflow-x-auto">
              <table className="min-w-[760px] w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="pb-3 font-semibold text-muted-foreground">Client</th>
                    <th className="pb-3 font-semibold text-muted-foreground hidden sm:table-cell">Refs</th>
                    <th className="pb-3 font-semibold text-muted-foreground hidden md:table-cell">Type</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Stage</th>
                    <th className="pb-3 font-semibold text-muted-foreground hidden lg:table-cell">Assignee</th>
                    <th className="pb-3 font-semibold text-muted-foreground hidden md:table-cell">Submitted</th>
                    <th className="pb-3 font-semibold text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {refunds.map((r: any) => (
                    <tr key={r.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3">
                        <Link href={`/bookings/${r.bookingId}?from=refunds`}>
                          <span className="font-medium hover:underline cursor-pointer" style={{ color: '#25736F' }}>
                            {r.clientName ?? `Booking #${r.bookingId}`}
                          </span>
                        </Link>
                        <p className="text-xs text-muted-foreground">#{r.bookingId}</p>
                      </td>
                      <td className="py-3 hidden sm:table-cell">
                        <div className="flex flex-col gap-0.5">
                          {r.ptsRef && <CopyableRef value={r.ptsRef} label="PTS" />}
                          {r.topdogRef && <CopyableRef value={r.topdogRef} label="TD" />}
                          {!r.ptsRef && !r.topdogRef && <span className="text-xs text-muted-foreground">—</span>}
                        </div>
                      </td>
                      <td className="py-3 hidden md:table-cell">
                        <span className="capitalize text-xs px-2 py-0.5 rounded-full"
                          style={{ background: '#FFF6ED', color: '#414141' }}>
                          {r.refundType}
                        </span>
                      </td>
                      <td className="py-3">
                        <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STAGE_COLOURS[r.pipelineStage] ?? "bg-gray-100 text-gray-700"}`}>
                          {r.pipelineStage ?? "New"}
                        </span>
                      </td>
                      <td className="py-3 hidden lg:table-cell text-xs text-muted-foreground">
                        {r.assignedToName ?? <span className="italic">Unassigned</span>}
                      </td>
                      <td className="py-3 text-muted-foreground hidden md:table-cell text-xs">
                        {format(new Date(r.createdAt), "dd MMM yyyy")}
                      </td>
                      <td className="py-3">
                        <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex flex-wrap items-center gap-1">
                          <Button variant="ghost" size="sm" className="gap-1 text-xs h-7"
                            onClick={() => setSelectedRefund(r)}>
                            <Eye size={12} />View
                          </Button>
                          <Link href="/refunds/pipeline">
                            <Button variant="ghost" size="sm" className="gap-1 text-xs h-7 hidden sm:flex">
                              <ExternalLink size={12} />Pipeline
                            </Button>
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

</main>
</div>
      {/* Refund detail dialog */}
      <Dialog open={!!selectedRefund} onOpenChange={() => setSelectedRefund(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Refund Request — {selectedRefundDetail?.clientName ?? `Booking #${selectedRefundDetail?.bookingId}`}
            </DialogTitle>
          </DialogHeader>
          {selectedRefundDetail && (
            <div className="space-y-4 text-sm">
              <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <p className="text-muted-foreground text-xs">Booking</p>
                  <Link href={`/bookings/${selectedRefundDetail.bookingId}?from=refunds`}>
                    <span className="font-medium hover:underline cursor-pointer" style={{ color: '#25736F' }}>
                      #{selectedRefundDetail.bookingId}
                    </span>
                  </Link>
                </div>
                {selectedRefundDetail.ptsRef && (
                  <div>
                    <p className="text-muted-foreground text-xs">PTS Ref</p>
                    <CopyableRef value={selectedRefundDetail.ptsRef} label="PTS" />
                  </div>
                )}
                {selectedRefundDetail.topdogRef && (
                  <div>
                    <p className="text-muted-foreground text-xs">TD Ref</p>
                    <CopyableRef value={selectedRefundDetail.topdogRef} label="TD" />
                  </div>
                )}
                <div>
                  <p className="text-muted-foreground text-xs">Type</p>
                  <p className="font-medium capitalize">{selectedRefundDetail.refundType}</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">Stage</p>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STAGE_COLOURS[selectedRefundDetail.pipelineStage] ?? "bg-gray-100 text-gray-700"}`}>
                    {selectedRefundDetail.pipelineStage ?? "New"}
                  </span>
                </div>
                {selectedRefundDetail.assignedToName && (
                  <div>
                    <p className="text-muted-foreground text-xs">Assigned To</p>
                    <p className="font-medium">{selectedRefundDetail.assignedToName}</p>
                  </div>
                )}
                <div>
                  <p className="text-muted-foreground text-xs">Submitted</p>
                  <p className="font-medium">{format(new Date(selectedRefundDetail.createdAt), "dd MMM yyyy, HH:mm")}</p>
                </div>
                {selectedRefundDetail.amountToClient && (
                  <div>
                    <p className="text-muted-foreground text-xs">Amount to Client</p>
                    <p className="font-medium">£{Number(selectedRefundDetail.amountToClient).toFixed(2)}</p>
                  </div>
                )}
              </div>

              <div>
                <p className="text-muted-foreground text-xs mb-1">Refund Reason</p>
                <p className="p-3 rounded-lg bg-muted text-foreground">{selectedRefundDetail.refundReason}</p>
              </div>

              <div>
                <p className="text-muted-foreground text-xs mb-1">Steps Taken</p>
                <p className="p-3 rounded-lg bg-muted text-foreground">{selectedRefundDetail.stepsTaken}</p>
              </div>

              {selectedRefundDetail.suppliers?.length > 0 && (
                <div>
                  <p className="text-muted-foreground text-xs mb-2">Supplier Refunds</p>
                  <div className="space-y-2">
                    {selectedRefundDetail.suppliers.map((s: any, i: number) => (
                      <div key={i} className="flex justify-between p-2 rounded border">
                        <span>{s.supplierName}</span>
                        <span className="font-medium">£{Number(s.amountDue).toFixed(2)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedRefundDetail.clientBankName && (
                <div className="p-3 rounded-lg border" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
                  <div className="flex items-center gap-2 mb-2">
                    <Lock size={14} style={{ color: '#059669' }} />
                    <p className="text-xs font-semibold text-green-700">Client Bank Details (Decrypted)</p>
                  </div>
                  <div className="portal-form-grid grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div>
                      <p className="text-muted-foreground">Account Name</p>
                      <p className="font-medium">{selectedRefundDetail.clientBankName}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Sort Code</p>
                      <p className="font-medium">{selectedRefundDetail.clientSortCode}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Account Number</p>
                      <p className="font-medium">{selectedRefundDetail.clientAccountNumber}</p>
                    </div>
                  </div>
                </div>
              )}

              <div className="portal-action-row max-sm:flex-col max-sm:items-stretch flex gap-2 pt-2">
                <Link href={`/bookings/${selectedRefundDetail.bookingId}?from=refunds`} className="min-w-0 flex-wrap flex-1">
                  <Button variant="outline" size="sm" className="w-full gap-1">
                    <ExternalLink size={12} />View Booking
                  </Button>
                </Link>
                <Link href="/refunds/pipeline" className="min-w-0 flex-wrap flex-1">
                  <Button size="sm" className="w-full gap-1" style={{ background: '#25736F', color: '#FFFFFF' }}>
                    <ExternalLink size={12} />Open in Pipeline
                  </Button>
                </Link>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
