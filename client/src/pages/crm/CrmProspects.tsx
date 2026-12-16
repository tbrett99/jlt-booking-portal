import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useLocation } from "wouter";
import { Search, ArrowRight } from "lucide-react";

const STAGES = ["All","New Enquiry","AR Submitted","AR Approved","Discovery Call Booked","Approved","Rejected","Lost","Won"] as const;

const stageColor: Record<string, string> = {
  "New Enquiry": "bg-blue-100 text-blue-700",
  "AR Submitted": "bg-yellow-100 text-yellow-700",
  "AR Approved": "bg-green-100 text-green-700",
  "Discovery Call Booked": "bg-purple-100 text-purple-700",
  "Approved": "bg-emerald-100 text-emerald-700",
  "Rejected": "bg-red-100 text-red-700",
  "Lost": "bg-gray-100 text-gray-600",
  "Won": "bg-amber-100 text-amber-700",
};

export default function CrmProspects() {
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("All");

  const { data: prospects = [] } = trpc.crm.prospects.list.useQuery();

  const filtered = (prospects as any[]).filter((p) => {
    const matchSearch = !search || `${p.firstName} ${p.lastName} ${p.email}`.toLowerCase().includes(search.toLowerCase());
    const matchStage = stageFilter === "All" || p.stage === stageFilter;
    return matchSearch && matchStage;
  });

  return (
    <div className="p-4 md:p-6 space-y-4 portal-page min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 portal-page-header">
        <div>
          <h1 className="text-xl font-bold">All Prospects</h1>
          <p className="text-sm text-muted-foreground">{filtered.length} of {(prospects as any[]).length}</p>
        </div>
      </div>

      <section aria-label="Prospect directory" className="portal-v2-section overflow-hidden">
        <div className="portal-v2-section-head"><h2 className="font-semibold">Prospect directory</h2></div>
        <div className="portal-v2-toolbar p-4 border-b">
        <div className="flex gap-2 sm:ml-auto flex-wrap portal-filters">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-8 h-8 w-52 text-sm max-sm:w-full max-sm:max-w-full" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select value={stageFilter} onValueChange={setStageFilter}>
            <SelectTrigger className="h-8 w-44 text-sm max-sm:w-full max-sm:max-w-full"><SelectValue /></SelectTrigger>
            <SelectContent>{STAGES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        </div>
        <div className="portal-table-scroll"><table className="w-full text-sm min-w-[640px]">
          <thead className="bg-muted/50 border-b">
            <tr>
              <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Prospect identity</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Phone / agent reference</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Stage &amp; tags</th>
              <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">Added</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y">
            {filtered.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No prospects found.</td></tr>
            ) : filtered.map((p: any) => (
              <tr key={p.id} className="hover:bg-muted/30 cursor-pointer" onClick={() => navigate(`/crm/prospects/${p.id}`)}>
                <td className="px-4 py-4 align-top"><p className="font-semibold">{p.firstName} {p.lastName}</p><p className="mt-1 text-xs text-muted-foreground">{p.email}</p></td>
                <td className="px-4 py-4 align-top"><p className="text-muted-foreground">{p.phone ?? "—"}</p><p className="mt-1 font-mono text-xs text-muted-foreground">{p.uniqueAgentId ?? "—"}</p></td>
                <td className="px-4 py-3">
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${stageColor[p.stage] ?? "bg-gray-100 text-gray-600"}`}>{p.stage}</span>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {(p.tags ?? []).slice(0, 3).map((t: string) => (
                      <span key={t} className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted font-medium">{t}</span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-4 align-top text-muted-foreground text-xs">{new Date(p.createdAt).toLocaleDateString("en-GB")}</td>
                <td className="px-4 py-3"><ArrowRight size={14} className="text-muted-foreground" /></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>
    </div>
  );
}
