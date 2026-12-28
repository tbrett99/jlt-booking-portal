import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Loader2, Search, PenLine, ArrowRight } from "lucide-react";
import { format } from "date-fns";
import { useLocation } from "wouter";

export default function AgentRequestAmendment() {
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");

  const { data: bookings, isLoading } = trpc.bookings.myBookings.useQuery();

  const activeBookings = (bookings ?? []).filter(
    (b) => b.currentStage !== "Cancelled"
  );

  const filtered = activeBookings.filter(
    (b) =>
      b.clientName.toLowerCase().includes(search.toLowerCase()) ||
      (b.topdogRef ?? "").toLowerCase().includes(search.toLowerCase())
  );

  const handleSelect = (bookingId: number) => {
    navigate(`/bookings/${bookingId}/amend`);
  };

  return (
    <div className="portal-page portal-v2-page min-w-0 p-3 sm:p-6 max-w-6xl mx-auto break-words">
      <div className="portal-page-header flex-col items-start mb-6">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <PenLine className="h-6 w-6 text-[#25736F]" />
          Request an Amendment
        </h1>
        <p className="text-muted-foreground mt-1">
          Select the booking you wish to amend to continue.
        </p>
      </div>

<div className="portal-v2-workspace grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
<main aria-label="Booking selection" className="portal-v2-main min-w-0 space-y-4">      <Card className="portal-panel">
        <CardHeader>
          <CardTitle className="text-base">1. Select Booking</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2 mb-4">
            <label className="block text-sm font-medium" htmlFor="booking-search">Search bookings</label>
            <div className="portal-filters relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              id="booking-search"
              className="pl-9"
              placeholder="Search by client name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            </div>
          </div>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-[#25736F]" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="text-center text-muted-foreground py-6 text-sm">No active bookings found.</p>
          ) : (
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {filtered.map((b) => (
                <button
                  key={b.id}
                  onClick={() => handleSelect(b.id)}
                  className="w-full text-left p-3 rounded-lg border border-border hover:border-[#B6DDD8] hover:bg-[#E6F4F1]/5 transition-colors group"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-medium text-foreground">{b.clientName}</p>
                      <p className="text-xs text-muted-foreground">
                        Departure: {b.departureDate ? format(new Date(b.departureDate), "dd/MM/yyyy") : "—"} ·{" "}
                        Stage: {b.currentStage}
                        <span hidden>{b.topdogRef ? ` · Topdog: ${b.topdogRef}` : ""}</span>
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-[#25736F] transition-colors flex-shrink-0 ml-3" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

</main>
<aside aria-label="Amendment steps" className="portal-v2-rail min-w-0 space-y-4">
<section className="portal-v2-section rounded-xl border bg-card p-4 space-y-3"><p className="portal-v2-eyebrow">Amendment request</p><h2 className="text-base font-semibold">Choose a file, then describe the change</h2><ol className="list-decimal pl-4 space-y-2 text-sm text-muted-foreground"><li>Find the traveller in your active bookings.</li><li>Select the amendment types on the next page.</li><li>Provide the supplier name and supplier reference before submitting.</li></ol>      <div className="mt-4">
        <Button variant="outline" onClick={() => navigate("/dashboard")}>
          Back
        </Button>
      </div>
</section>
</aside>
</div>
    </div>
  );
}
