import { useState, useRef, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { parseSupplierTags } from "@shared/supplier-taxonomy";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  Search,
  Globe,
  Phone,
  Mail,
  User,
  Lock,
  Unlock,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  Play,
  Building2,
  Tag,
  MapPin,
  Copy,
  Check,
  Eye,
  EyeOff,
  Sparkles,
  MessageSquare,
  X,
  Send,
  Loader2,
  Star,
  AlertCircle,
  Instagram,
  Images,
  Link,
  Users,
  Lightbulb,
  KeyRound,
  Clock,
  Paperclip,
  FileText,
  Download,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";

// ─── Types ────────────────────────────────────────────────────────────────────
type Supplier = {
  id: number;
  name: string;
  description: string | null;
  shortDescription: string | null;
  publicWebsite: string | null;
  tradeWebsite: string | null;
  additionalWebsite: string | null;
  agencyId: string | null;
  loginUsername: string | null;
  loginPassword: string | null;
  commission: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  mediaAssetsUrl: string | null;
  accountManager: string | null;
  phone: string | null;
  email: string | null;
  outOfHoursContactName: string | null;
  outOfHoursPhone: string | null;
  outOfHoursEmail: string | null;
  outOfHoursNotes: string | null;
  generalNotes: string | null;
  video1: string | null;
  video2: string | null;
  video3: string | null;
  video4?: string | null;
  video5?: string | null;
  categories: string | null;
  travelTypes?: string | null;
  locations: string | null;
  imageUrl: string | null;
  adminUsername: string | null;
  adminPassword: string | null;
  adminNotes: string | null;
  credentialStage: number;
  isActive: number;
  usp: string | null;
  priceTier: string | null;
  notSuitableFor: string | null;
  aiSummary: string | null;
  idealClient: string | null;
  bookingTips: string | null;
  requiresLoginRequest?: boolean;
  loginRequestNotes?: string | null;
  isPreferredPartner?: boolean;
  preferredPartnerNote?: string | null;
};

type AiSearchResult = {
  id: number;
  name: string;
  imageUrl: string | null;
  categories: string | null;
  travelTypes?: string | null;
  commission: string | null;
  aiSummary: string | null;
  relevanceNote: string;
  score: number;
};

function formatAttachmentSize(fileSize: number | null | undefined) {
  if (!fileSize || fileSize < 1) return null;
  if (fileSize < 1024) return `${fileSize} B`;
  if (fileSize < 1024 * 1024) return `${(fileSize / 1024).toFixed(1)} KB`;
  return `${(fileSize / (1024 * 1024)).toFixed(1)} MB`;
}

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

// ─── Credential field with copy/show ─────────────────────────────────────────
function CredentialField({
  label,
  value,
  isPassword = false,
}: {
  label: string;
  value: string;
  isPassword?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="min-w-0 flex items-center gap-2 bg-muted/50 rounded-md px-3 py-2">
      <span className="text-xs text-muted-foreground w-24 shrink-0">
        {label}
      </span>
      <span className="flex-1 font-mono text-sm truncate">
        {isPassword && !visible ? "••••••••••" : value}
      </span>
      <div className="min-w-0 portal-action-row flex flex-wrap gap-1 shrink-0 flex-col items-stretch sm:flex-row sm:items-center">
        {isPassword && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={() => setVisible(!visible)}
          >
            {visible ? (
              <EyeOff className="h-3 w-3" />
            ) : (
              <Eye className="h-3 w-3" />
            )}
          </Button>
        )}
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={copy}>
          {copied ? (
            <Check className="h-3 w-3 text-green-500" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
        </Button>
      </div>
    </div>
  );
}

// ─── HTML cleaner for supplier descriptions ─────────────────────────────────
function cleanSupplierHtml(raw: string): string {
  return (
    raw
      // Remove HTML comments (WordPress block comments like <!-- wp:paragraph -->)
      .replace(/<!--[\s\S]*?-->/g, "")
      // Fix CSV separator artifact: "; <" should just be "<"
      .replace(/;\s*(<\/?)/g, "$1")
      // Remove WordPress block wrapper divs but keep their content
      .replace(/<div[^>]*class="[^"]*wp-block[^"]*"[^>]*>/gi, "")
      .replace(/<\/div>/gi, "")
      // Convert wp-block-quote blockquotes to a cleaner version
      .replace(
        /<blockquote[^>]*class="[^"]*wp-block-quote[^"]*"[^>]*>/gi,
        '<blockquote class="supplier-blockquote">'
      )
      // Make all external links open in new tab safely
      .replace(/<a\s/gi, '<a target="_blank" rel="noopener noreferrer" ')
      // Replace &nbsp; bullet indentation patterns (e.g. •&nbsp;&nbsp;&nbsp;) with just the bullet
      .replace(/•(&nbsp;)+/g, "• ")
      // Replace o&nbsp;&nbsp;&nbsp; sub-bullet patterns
      .replace(/o(&nbsp;)+/g, "  – ")
      // Remove empty paragraphs
      .replace(/<p>(&nbsp;|\s)*<\/p>/gi, "")
      // Collapse multiple blank lines
      .replace(/(\s*<br\s*\/?>\s*){3,}/gi, "<br>")
      .trim()
  );
}

// ─── Price tier badge ─────────────────────────────────────────────────────────
function PriceTierBadge({ tier }: { tier: string | null }) {
  if (!tier) return null;
  const map: Record<string, { label: string; className: string }> = {
    budget: {
      label: "Budget",
      className: "bg-green-100 text-green-700 border-green-200",
    },
    "mid-range": {
      label: "Mid-Range",
      className: "bg-blue-100 text-blue-700 border-blue-200",
    },
    luxury: {
      label: "Luxury",
      className: "bg-purple-100 text-purple-700 border-purple-200",
    },
    "ultra-luxury": {
      label: "Ultra Luxury",
      className: "bg-amber-100 text-amber-700 border-amber-200",
    },
  };
  const config = map[tier.toLowerCase()] ?? {
    label: tier,
    className: "bg-muted text-muted-foreground",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border font-medium ${config.className}`}
    >
      <Star className="h-3 w-3" />
      {config.label}
    </span>
  );
}

// ─── Supplier card ────────────────────────────────────────────────────────────
function SupplierCard({
  supplier,
  agentStage,
  onClick,
  relevanceNote,
}: {
  supplier: Supplier | AiSearchResult;
  agentStage: number;
  onClick: () => void;
  relevanceNote?: string;
}) {
  const cats = parseSupplierTags(supplier.categories);
  const hasCredentials =
    "loginUsername" in supplier
      ? supplier.loginUsername || supplier.loginPassword
      : false;
  const credentialStage =
    "credentialStage" in supplier ? supplier.credentialStage : 1;
  const credentialsLocked = hasCredentials && agentStage < credentialStage;

  const isPreferred =
    "isPreferredPartner" in supplier &&
    (supplier as Supplier).isPreferredPartner;
  const preferredNote = isPreferred
    ? (supplier as Supplier).preferredPartnerNote
    : null;
  const hasUrgentSupport =
    "outOfHoursPhone" in supplier &&
    Boolean(
      (supplier as Supplier).outOfHoursPhone ||
        (supplier as Supplier).outOfHoursEmail
    );

  const travelTypes = parseSupplierTags(
    "travelTypes" in supplier ? supplier.travelTypes : null
  );
  const description =
    "shortDescription" in supplier
      ? supplier.shortDescription
      : supplier.aiSummary;
  return (
    <button
      onClick={onClick}
      className="supplier-directory-card group flex h-full min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card p-5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border bg-muted/20 p-2">
          {supplier.imageUrl ? (
            <img
              src={supplier.imageUrl}
              alt=""
              className="max-h-full max-w-full object-contain"
              loading="lazy"
            />
          ) : (
            <Building2 className="h-6 w-6 text-primary/60" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold group-hover:text-primary">
            {supplier.name}
          </h3>
          {cats.length > 0 && (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
              {cats.join(" · ")}
            </p>
          )}
        </div>
        {credentialsLocked ? (
          <Lock className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
        ) : hasCredentials ? (
          <Unlock className="mt-1 h-4 w-4 shrink-0 text-primary" />
        ) : null}
      </div>
      {isPreferred && (
        <div className="space-y-1">
          <Badge
            variant="outline"
            className="border-amber-200 bg-amber-50 text-amber-800"
          >
            <Star className="mr-1 h-3 w-3" />
            Preferred Partner
          </Badge>
          {preferredNote && (
            <p className="line-clamp-2 text-xs text-muted-foreground">
              {preferredNote}
            </p>
          )}
        </div>
      )}
      {description && (
        <p className="line-clamp-2 text-sm leading-relaxed text-muted-foreground">
          {description.replace(/<[^>]*>/g, " ")}
        </p>
      )}
      {relevanceNote && (
        <p className="line-clamp-2 text-sm text-primary">{relevanceNote}</p>
      )}
      {travelTypes.length > 0 && (
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {travelTypes.slice(0, 3).map(tag => (
            <Badge key={tag} variant="secondary" className="text-xs">
              {tag}
            </Badge>
          ))}
          {travelTypes.length > 3 && (
            <Badge variant="outline" className="text-xs">
              +{travelTypes.length - 3}
            </Badge>
          )}
        </div>
      )}
      <div className="mt-auto flex min-w-0 flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs">
        <span className="min-w-0 text-muted-foreground">
          {supplier.commission || "View supplier information"}
        </span>
        <span className="inline-flex items-center font-semibold text-primary">
          View supplier <ChevronRight className="ml-1 h-3.5 w-3.5" />
        </span>
      </div>
      {hasUrgentSupport && (
        <span className="inline-flex items-center gap-1 text-xs text-red-700">
          <AlertTriangle className="h-3 w-3" />
          Urgent support available
        </span>
      )}
    </button>
  );
}

// ─── Supplier detail modal ────────────────────────────────────────────────────
function SupplierModal({
  supplierId,
  agentStage,
  isAdmin,
  onClose,
  businessStaffMode = false,
}: {
  supplierId: number;
  agentStage: number;
  isAdmin: boolean;
  onClose: () => void;
  businessStaffMode?: boolean;
}) {
  const { data: supplier, isLoading } = trpc.suppliers.get.useQuery(
    { id: supplierId },
    { staleTime: 60000 }
  );
  const { data: attachments, isLoading: attachmentsLoading } =
    trpc.suppliers.listAttachments.useQuery(
      { supplierId },
      { enabled: !isLoading && !!supplier, staleTime: 60000 }
    );
  const { data: myLoginRequests, refetch: refetchRequests } =
    trpc.suppliers.getMyLoginRequests.useQuery(undefined, {
      staleTime: 30000,
      enabled: !businessStaffMode,
    });
  const requestLoginMutation = trpc.suppliers.requestLogin.useMutation({
    onSuccess: data => {
      if (data.alreadyRequested) {
        toast.info("You have already submitted a request for this supplier.");
      } else {
        toast.success(
          "Request sent! The JLT team will set up your login and be in touch."
        );
        refetchRequests();
      }
    },
    onError: e => toast.error(e.message),
  });
  const hasPendingRequest =
    myLoginRequests?.some(
      r => r.supplierId === supplierId && r.status === "pending"
    ) ?? false;

  if (isLoading) {
    return (
      <Dialog open onOpenChange={onClose}>
        <DialogContent
          className="portal-panel min-w-0 max-h-[calc(100dvh-2rem)] overflow-y-auto"
          style={{ maxWidth: "min(1024px,95vw)", width: "95vw" }}
        >
          <div className="space-y-4">
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (!supplier) return null;

  const cats = parseSupplierTags(supplier.categories);
  const locs = supplier.locations?.split(";").filter(Boolean) ?? [];
  const hasCredentials = supplier.loginUsername || supplier.loginPassword;
  const credentialsLocked =
    hasCredentials && agentStage < supplier.credentialStage;
  const uspLines = supplier.usp?.split("\n").filter(Boolean) ?? [];

  const travelTypes = parseSupplierTags(supplier.travelTypes);
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        className="portal-panel supplier-detail-dialog flex min-w-0 flex-col gap-0 overflow-hidden p-0"
        aria-describedby={undefined}
      >
        <DialogHeader className="shrink-0 border-b bg-primary/[0.035] px-5 py-5 pr-12 sm:px-6 sm:pr-12">
          <div className="flex min-w-0 items-start gap-3">
            {supplier.imageUrl && (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border bg-card p-2">
                <img
                  src={supplier.imageUrl}
                  alt=""
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            )}
            <div className="min-w-0 flex-1 text-left">
              <DialogTitle className="break-words text-xl">
                {supplier.name}
              </DialogTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                {cats.join(" · ") || "Supplier information"}
              </p>
              {supplier.isPreferredPartner && (
                <Badge
                  variant="outline"
                  className="mt-2 border-amber-200 bg-amber-50 text-xs text-amber-800"
                >
                  <Star className="mr-1 h-3 w-3" />
                  JLT Preferred Partner
                </Badge>
              )}
            </div>
          </div>
          {(supplier.tradeWebsite || supplier.publicWebsite) && (
            <div className="mt-4 flex flex-wrap gap-2">
              {supplier.tradeWebsite && (
                <Button asChild size="sm">
                  <a
                    href={supplier.tradeWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink className="mr-2 h-3.5 w-3.5" />
                    Trade portal
                  </a>
                </Button>
              )}
              {supplier.publicWebsite && (
                <Button asChild size="sm" variant="outline">
                  <a
                    href={supplier.publicWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Globe className="mr-2 h-3.5 w-3.5" />
                    Public website
                  </a>
                </Button>
              )}
            </div>
          )}
        </DialogHeader>
        <div className="shrink-0 px-5 pt-3 sm:px-6">
          {/* Emergency & out-of-hours support */}
          {(supplier.outOfHoursPhone ||
            supplier.outOfHoursEmail ||
            supplier.outOfHoursContactName ||
            supplier.outOfHoursNotes) && (
            <details className="supplier-urgent rounded-xl border border-red-200 bg-red-50/60 px-4 py-3">
              <summary className="cursor-pointer text-sm font-semibold text-red-900">
                Emergency &amp; Out-of-Hours Support{" "}
                <span className="ml-2 text-xs font-normal">
                  Urgent use only — view contact details
                </span>
              </summary>
              <div className="pt-3">
                <div className="min-w-0 flex items-start gap-3">
                  <div className="rounded-full bg-red-600 p-2 text-white shadow-sm">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="min-w-0 flex flex-wrap items-center gap-2">
                      <h4 className="text-base font-bold text-red-950">
                        Emergency &amp; Out-of-Hours Support
                      </h4>
                      <Badge className="bg-red-600 text-xs text-white hover:bg-red-600">
                        Urgent use only
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-red-800">
                      Use this supplier contact only when urgent support is
                      needed outside normal hours.
                    </p>
                    {supplier.outOfHoursContactName && (
                      <p className="mt-3 flex items-center gap-2 text-sm font-semibold text-red-950">
                        <User className="h-4 w-4 shrink-0" />{" "}
                        {supplier.outOfHoursContactName}
                      </p>
                    )}
                    <div className="min-w-0 mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                      {supplier.outOfHoursPhone && (
                        <a
                          href={`tel:${supplier.outOfHoursPhone.replace(/\s+/g, "")}`}
                          className="inline-flex items-center justify-center gap-2 rounded-md bg-red-700 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-800"
                        >
                          <Phone className="h-4 w-4" /> Call{" "}
                          {supplier.outOfHoursPhone}
                        </a>
                      )}
                      {supplier.outOfHoursEmail && (
                        <a
                          href={`mailto:${supplier.outOfHoursEmail}`}
                          className="inline-flex items-center justify-center gap-2 rounded-md border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-800 transition-colors hover:bg-red-100"
                        >
                          <Mail className="h-4 w-4" /> Email urgent support
                        </a>
                      )}
                    </div>
                    {supplier.outOfHoursNotes && (
                      <p className="mt-3 whitespace-pre-wrap rounded-md border border-red-200 bg-white/70 px-3 py-2 text-sm leading-relaxed text-red-900">
                        {supplier.outOfHoursNotes}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </details>
          )}
        </div>
        <Tabs
          defaultValue="overview"
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <div className="shrink-0 overflow-x-auto border-b px-5 sm:px-6">
            <TabsList
              className="h-auto w-max justify-start gap-1 rounded-none bg-transparent p-0"
              aria-label="Supplier details"
            >
              <TabsTrigger
                value="overview"
                className="min-h-12 rounded-none border-b-2 border-transparent px-3 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
              >
                Overview
              </TabsTrigger>
              <TabsTrigger
                value="booking"
                className="min-h-12 rounded-none border-b-2 border-transparent px-3 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
              >
                Booking &amp; access
              </TabsTrigger>
              <TabsTrigger
                value="contacts"
                className="min-h-12 rounded-none border-b-2 border-transparent px-3 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
              >
                Contacts
              </TabsTrigger>
              <TabsTrigger
                value="resources"
                className="min-h-12 rounded-none border-b-2 border-transparent px-3 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
              >
                Training &amp; resources
              </TabsTrigger>
            </TabsList>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
            <TabsContent value="overview" className="m-0 space-y-5">
              <div className="grid min-w-0 items-start gap-5 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-5">
                  {/* Preferred Partner note */}
                  {supplier.isPreferredPartner && (
                    <div className="min-w-0 bg-gradient-to-r from-amber-50 to-yellow-50 border border-amber-300 rounded-lg px-4 py-3 flex items-start gap-3">
                      <span className="text-lg shrink-0">⭐</span>
                      <div>
                        <p className="text-sm font-semibold text-amber-900">
                          JLT Preferred Partner
                        </p>
                        {supplier.preferredPartnerNote && (
                          <p className="text-sm text-amber-800 mt-0.5">
                            {supplier.preferredPartnerNote}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {/* AI Summary */}
                  {supplier.aiSummary && (
                    <div className="bg-primary/5 border border-primary/20 rounded-lg p-3">
                      <p className="text-xs font-semibold text-primary mb-1 flex items-center gap-1">
                        <Sparkles className="h-3 w-3" /> AI Summary
                      </p>
                      <p className="text-sm text-foreground/80">
                        {supplier.aiSummary}
                      </p>
                    </div>
                  )}

                  {/* USP */}
                  {uspLines.length > 0 && (
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold">
                        Key Selling Points
                      </h4>
                      <ul className="space-y-1">
                        {uspLines.map((line, i) => (
                          <li
                            key={i}
                            className="text-sm text-muted-foreground flex items-start gap-1"
                          >
                            <span className="text-primary mt-0.5">•</span>
                            <span>{line.replace(/^[•\-\*]\s*/, "")}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Description */}
                  {supplier.description && (
                    <div className="space-y-2">
                      <h4 className="text-sm font-semibold">About</h4>
                      <div
                        className="portal-table-scroll supplier-description text-sm text-muted-foreground prose prose-sm max-w-none break-words [overflow-wrap:anywhere]"
                        dangerouslySetInnerHTML={{
                          __html: cleanSupplierHtml(supplier.description),
                        }}
                      />
                    </div>
                  )}

                  {!supplier.description && !supplier.aiSummary && (
                    <p className="text-sm text-muted-foreground">
                      No overview has been added yet. Use the other tabs for
                      available booking, contact and training information.
                    </p>
                  )}
                </div>
                <aside
                  className="min-w-0 space-y-4 rounded-xl border bg-muted/20 p-4"
                  aria-label="Supplier at a glance"
                >
                  <h4 className="text-sm font-semibold">At a glance</h4>
                  {supplier.commission && (
                    <div>
                      <p className="text-xs text-muted-foreground">
                        Commission
                      </p>
                      <p className="mt-1 text-sm font-medium">
                        {supplier.commission}
                      </p>
                    </div>
                  )}
                  <PriceTierBadge tier={supplier.priceTier ?? null} />
                  {travelTypes.length > 0 && (
                    <div>
                      <p className="mb-2 text-xs text-muted-foreground">
                        Travel types
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {travelTypes.map(tag => (
                          <Badge key={tag} variant="secondary">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                  {/* Locations */}
                  {locs.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-sm font-semibold flex items-center gap-2">
                        <MapPin className="h-4 w-4" /> Destinations
                      </h4>
                      <div className="min-w-0 flex flex-wrap gap-1">
                        {locs.map(loc => (
                          <Badge
                            key={loc}
                            variant="outline"
                            className="text-xs"
                          >
                            {loc}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Ideal Client */}
                  {(supplier as any).idealClient && (
                    <div className="min-w-0 flex items-start gap-2 bg-green-50 border border-green-200 rounded-lg p-3">
                      <Users className="h-4 w-4 text-green-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-semibold text-green-700">
                          Ideal for
                        </p>
                        <p className="text-xs text-green-700 mt-0.5">
                          {(supplier as any).idealClient}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Not suitable for */}
                  {supplier.notSuitableFor && (
                    <div className="min-w-0 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3">
                      <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs font-semibold text-amber-700">
                          Not ideal for
                        </p>
                        <p className="text-xs text-amber-600 mt-0.5">
                          {supplier.notSuitableFor}
                        </p>
                      </div>
                    </div>
                  )}
                </aside>
              </div>
            </TabsContent>
            <TabsContent value="booking" className="m-0 space-y-5">
              {/* Booking Tips */}
              {(supplier as any).bookingTips && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
                  <p className="text-xs font-semibold text-blue-700 mb-1 flex items-center gap-1">
                    <Lightbulb className="h-3 w-3" /> Agent Booking Tips
                  </p>
                  <ul className="space-y-1">
                    {(supplier as any).bookingTips
                      .split(/\n|(?=•)/)
                      .filter((l: string) => l.trim())
                      .map((line: string, i: number) => (
                        <li
                          key={i}
                          className="text-xs text-blue-700 flex items-start gap-1"
                        >
                          <span className="text-blue-500 mt-0.5 shrink-0">
                            •
                          </span>
                          <span>{line.replace(/^[•\-\*]\s*/, "")}</span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}

              {/* Personal login request */}
              {!businessStaffMode && (supplier as any).requiresLoginRequest && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-muted-foreground" />
                    Personal Login
                  </h4>
                  {hasPendingRequest ? (
                    <div className="min-w-0 flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 px-4 py-3">
                      <Clock className="h-4 w-4 text-amber-500 shrink-0" />
                      <div>
                        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
                          Request submitted
                        </p>
                        <p className="text-xs text-amber-600 dark:text-amber-500">
                          The JLT team will set up your login and be in touch.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm text-muted-foreground">
                        This supplier requires a personal login. Click below and
                        the JLT team will set one up for you.
                      </p>
                      {(supplier as any).loginRequestNotes && (
                        <p className="text-xs text-muted-foreground italic">
                          {(supplier as any).loginRequestNotes}
                        </p>
                      )}
                      <Button
                        size="sm"
                        onClick={() =>
                          requestLoginMutation.mutate({ supplierId })
                        }
                        disabled={requestLoginMutation.isPending}
                        className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-2"
                      >
                        {requestLoginMutation.isPending ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <KeyRound className="h-3.5 w-3.5" />
                        )}
                        Request Access
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Login credentials */}
              {!businessStaffMode && hasCredentials && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    {credentialsLocked ? (
                      <Lock className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <Unlock className="h-4 w-4 text-green-500" />
                    )}
                    Login Credentials
                  </h4>
                  {credentialsLocked ? (
                    <div className="bg-muted/50 rounded-lg p-4 text-center">
                      <Lock className="h-6 w-6 text-muted-foreground mx-auto mb-2" />
                      <p className="text-sm text-muted-foreground">
                        Credentials unlock at Stage {supplier.credentialStage}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Contact your team leader to unlock
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {supplier.agencyId && (
                        <CredentialField
                          label="Agency ID"
                          value={supplier.agencyId}
                        />
                      )}
                      {supplier.loginUsername && (
                        <CredentialField
                          label="Username"
                          value={supplier.loginUsername}
                        />
                      )}
                      {supplier.loginPassword && (
                        <CredentialField
                          label="Password"
                          value={supplier.loginPassword}
                          isPassword
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Notes */}
              {supplier.generalNotes && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold">General Notes</h4>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                    {supplier.generalNotes}
                  </p>
                </div>
              )}

              {/* Admin-only section */}
              {!businessStaffMode &&
                isAdmin &&
                (supplier.adminUsername ||
                  supplier.adminPassword ||
                  supplier.adminNotes) && (
                  <div className="space-y-2 border border-amber-500/30 rounded-lg p-3 bg-amber-500/5">
                    <h4 className="text-sm font-semibold text-amber-600 flex items-center gap-2">
                      <Lock className="h-4 w-4" /> Admin Credentials (Admin
                      Only)
                    </h4>
                    {supplier.adminUsername && (
                      <CredentialField
                        label="Username"
                        value={supplier.adminUsername}
                      />
                    )}
                    {supplier.adminPassword && (
                      <CredentialField
                        label="Password"
                        value={supplier.adminPassword}
                        isPassword
                      />
                    )}
                    {supplier.adminNotes && (
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap">
                        {supplier.adminNotes}
                      </p>
                    )}
                  </div>
                )}
              {businessStaffMode && (
                <p className="rounded-xl border bg-muted/20 p-4 text-sm text-muted-foreground">
                  Supplier information and booking guidance are available here.
                  Credentials and personal login requests are not available in
                  this staff resource view.
                </p>
              )}
              {!supplier.bookingTips &&
                !supplier.generalNotes &&
                !hasCredentials &&
                !supplier.requiresLoginRequest &&
                !businessStaffMode && (
                  <p className="text-sm text-muted-foreground">
                    No booking or access guidance has been added. Use the
                    supplier's trade portal or contact details for help.
                  </p>
                )}
            </TabsContent>
            <TabsContent value="contacts" className="m-0 space-y-5">
              {/* Contact */}
              {(supplier.accountManager ||
                supplier.phone ||
                supplier.email) && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <User className="h-4 w-4" /> Contact
                  </h4>
                  <div className="space-y-1 text-sm text-muted-foreground">
                    {supplier.accountManager && (
                      <p className="flex items-center gap-2">
                        <User className="h-3.5 w-3.5" />{" "}
                        {supplier.accountManager}
                      </p>
                    )}
                    {supplier.phone && (
                      <p className="flex items-center gap-2">
                        <Phone className="h-3.5 w-3.5" /> {supplier.phone}
                      </p>
                    )}
                    {supplier.email && (
                      <a
                        href={`mailto:${supplier.email}`}
                        className="flex items-center gap-2 hover:text-primary"
                      >
                        <Mail className="h-3.5 w-3.5" /> {supplier.email}
                      </a>
                    )}
                  </div>
                </div>
              )}

              {!(
                supplier.accountManager ||
                supplier.phone ||
                supplier.email
              ) && (
                <p className="text-sm text-muted-foreground">
                  No general contact has been added. Any available urgent
                  contact remains above.
                </p>
              )}
            </TabsContent>
            <TabsContent value="resources" className="m-0 space-y-5">
              {/* Training videos */}
              {(supplier.video1 ||
                supplier.video2 ||
                supplier.video3 ||
                supplier.video4 ||
                supplier.video5) && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <Play className="h-4 w-4" /> Training Videos
                  </h4>
                  <div className="space-y-3">
                    {[
                      supplier.video1,
                      supplier.video2,
                      supplier.video3,
                      supplier.video4,
                      supplier.video5,
                    ]
                      .filter(Boolean)
                      .map((url, i) => {
                        const loomMatch = url!.match(
                          /loom\.com\/(?:share|embed)\/([a-zA-Z0-9]+)/
                        );
                        const embedId = loomMatch?.[1];
                        return embedId ? (
                          <div
                            key={i}
                            className="relative w-full rounded-lg overflow-hidden border border-border"
                            style={{ paddingTop: "56.25%" }}
                          >
                            <iframe
                              src={`https://www.loom.com/embed/${embedId}`}
                              className="absolute inset-0 w-full h-full"
                              allowFullScreen
                              title={`Training Video ${i + 1}`}
                            />
                          </div>
                        ) : (
                          <a
                            key={i}
                            href={url!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 text-sm text-primary hover:underline"
                          >
                            <Play className="h-3.5 w-3.5" /> Training Video{" "}
                            {i + 1}
                          </a>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Supplier documents */}
              {(attachmentsLoading || (attachments?.length ?? 0) > 0) && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <Paperclip className="h-4 w-4" /> Documents & Resources
                  </h4>
                  {attachmentsLoading ? (
                    <div className="min-w-0 flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Loading
                      documents…
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {attachments?.map(attachment => {
                        // prettier-ignore
                        const fileSize = formatAttachmentSize(attachment.fileSize);
                        return (
                          <a
                            key={attachment.id}
                            href={attachment.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-sm transition-colors hover:bg-muted/50"
                          >
                            <FileText className="h-4 w-4 shrink-0 text-primary" />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {attachment.fileName}
                            </span>
                            {fileSize && (
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {fileSize}
                              </span>
                            )}
                            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary">
                              <Download className="h-3.5 w-3.5" /> Open
                            </span>
                          </a>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Websites & Links */}
              {(supplier.additionalWebsite ||
                supplier.facebookUrl ||
                supplier.instagramUrl ||
                supplier.mediaAssetsUrl) && (
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold flex items-center gap-2">
                    <Globe className="h-4 w-4" /> Links
                  </h4>
                  <div className="space-y-1">
                    {supplier.additionalWebsite && (
                      <a
                        href={supplier.additionalWebsite}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 text-sm text-primary hover:underline"
                      >
                        <Link className="h-3.5 w-3.5" /> Additional Website
                      </a>
                    )}
                    {supplier.facebookUrl && (
                      <a
                        href={supplier.facebookUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 text-sm text-primary hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Facebook
                      </a>
                    )}
                    {supplier.instagramUrl && (
                      <a
                        href={supplier.instagramUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 text-sm text-primary hover:underline"
                      >
                        <Instagram className="h-3.5 w-3.5" /> Instagram
                      </a>
                    )}
                    {supplier.mediaAssetsUrl && (
                      <a
                        href={supplier.mediaAssetsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-2 text-sm text-primary hover:underline"
                      >
                        <Images className="h-3.5 w-3.5" /> Media Assets
                      </a>
                    )}
                  </div>
                </div>
              )}

              {!attachmentsLoading &&
                !attachments?.length &&
                !supplier.video1 &&
                !supplier.video2 &&
                !supplier.video3 &&
                !supplier.video4 &&
                !supplier.video5 &&
                !supplier.additionalWebsite &&
                !supplier.facebookUrl &&
                !supplier.instagramUrl &&
                !supplier.mediaAssetsUrl && (
                  <p className="text-sm text-muted-foreground">
                    No training or resources have been added yet.
                  </p>
                )}
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

// ─── AI Chat Panel ────────────────────────────────────────────────────────────
function AiChatPanel({
  onClose,
  onSelectSupplier,
}: {
  onClose: () => void;
  onSelectSupplier: (id: number) => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content:
        'Hi! Tell me about the trip you\'re planning and I\'ll recommend the best suppliers for your client. For example: *"Luxury honeymoon in the Maldives, budget around £8k"* or *"Family safari in Kenya, 2 adults 2 children"*',
    },
  ]);
  const [input, setInput] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const chatMutation = trpc.suppliers.aiChat.useMutation({
    onSuccess: data => {
      const reply =
        typeof data.reply === "string" ? data.reply : String(data.reply);
      setMessages(prev => [
        ...prev,
        { role: "assistant" as const, content: reply },
      ]);
    },
    onError: () => {
      setMessages(prev => [
        ...prev,
        {
          role: "assistant",
          content: "Sorry, I had trouble processing that. Please try again.",
        },
      ]);
    },
  });

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const send = () => {
    const text = input.trim();
    if (!text || chatMutation.isPending) return;
    setMessages(prev => [...prev, { role: "user", content: text }]);
    setInput("");
    chatMutation.mutate({
      messages: [...messages, { role: "user" as const, content: text }],
    });
  };

  return (
    <div className="min-w-0 flex flex-col h-full">
      {/* Header */}
      <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between px-4 py-3 border-b border-border flex-col items-stretch sm:flex-row sm:items-center">
        <div className="min-w-0 flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <span className="font-semibold text-sm">AI Supplier Assistant</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Messages */}
      <ScrollArea
        className="min-h-0 min-w-0 flex-1 px-4 py-3"
        ref={scrollRef as any}
      >
        <div className="space-y-3">
          {messages.map((msg, i) => (
            <div
              key={i}
              className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
                  msg.role === "user"
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-foreground"
                }`}
              >
                {msg.content.split("\n").map((line, j) => (
                  <p key={j} className={j > 0 ? "mt-1" : ""}>
                    {line}
                  </p>
                ))}
              </div>
            </div>
          ))}
          {chatMutation.isPending && (
            <div className="min-w-0 flex justify-start">
              <div className="bg-muted rounded-xl px-3 py-2">
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              </div>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Input */}
      <div className="px-4 py-3 border-t border-border">
        <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
          <Textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            placeholder="Describe the trip..."
            className="min-h-[60px] max-h-[120px] resize-none text-sm"
          />
          <Button
            size="icon"
            onClick={send}
            disabled={!input.trim() || chatMutation.isPending}
            className="shrink-0 self-end"
          >
            <Send className="h-4 w-4" />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          Press Enter to send, Shift+Enter for new line
        </p>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function SupplierDirectory({
  businessStaffMode = false,
}: { businessStaffMode?: boolean } = {}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin" || user?.role === "super_admin";

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [page, setPage] = useState(1);
  const [travelType, setTravelType] = useState("all");
  const [location, setLocation] = useState("all");
  const [preferredOnly, setPreferredOnly] = useState(false);
  // Assistant citations can open a specific agent-visible supplier directly.
  // Invalid values safely fall back to the normal directory view.
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    const value = Number(
      new URLSearchParams(window.location.search).get("supplierId")
    );
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  });

  // AI search state
  const [aiQuery, setAiQuery] = useState("");
  const [activeAiQuery, setActiveAiQuery] = useState<string | null>(null);
  const [showAiSearch, setShowAiSearch] = useState(false);
  const [showAiChat, setShowAiChat] = useState(false);

  const { data: aiSearchData, isFetching: aiSearchLoading } =
    trpc.suppliers.aiSearch.useQuery(
      { query: activeAiQuery ?? "", limit: 12 },
      {
        enabled: !businessStaffMode && !!activeAiQuery,
        staleTime: 30 * 60 * 1000, // cache 30 min — same query won't re-call LLM
        retry: false,
      }
    );

  const aiResults: AiSearchResult[] | null = activeAiQuery
    ? ((aiSearchData?.results ?? null) as AiSearchResult[] | null)
    : null;
  const aiSearchSummary = aiSearchData?.searchSummary ?? "";

  const {
    data,
    isLoading,
    error: listError,
  } = trpc.suppliers.list.useQuery(
    {
      search: search || undefined,
      category: category !== "all" ? category : undefined,
      page,
      pageSize: 24,
      travelType: travelType !== "all" ? travelType : undefined,
      location: location !== "all" ? location : undefined,
      preferredOnly: preferredOnly || undefined,
    },
    { staleTime: 60000, enabled: !aiResults }
  );

  const { data: categories } = trpc.suppliers.categories.useQuery(undefined, {
    staleTime: 300000,
  });

  const { data: travelTypes } = trpc.suppliers.travelTypes.useQuery(undefined, {
    staleTime: 300000,
  });
  const { data: locations } = trpc.suppliers.locations.useQuery(undefined, {
    staleTime: 300000,
  });

  const { data: preferredPartners } = trpc.suppliers.preferredPartners.useQuery(
    undefined,
    {
      staleTime: 120000,
    }
  );

  const agentStage = data?.agentStage ?? 1;

  const stageDescription = businessStaffMode
    ? "Supplier information, contacts and training resources"
    : agentStage === 1
      ? "Stage 1 — General info & training videos only"
      : agentStage === 2
        ? "Stage 2 — Credentials unlocked for most suppliers"
        : "Stage 3 — Full access to all supplier credentials";

  const runAiSearch = () => {
    const q = aiQuery.trim();
    if (!q) return;
    setActiveAiQuery(q);
  };

  const clearAiSearch = () => {
    setActiveAiQuery(null);
    setAiQuery("");
    setShowAiSearch(false);
  };

  return (
    <div className="portal-page flex min-w-0 flex-col gap-4 lg:h-full lg:flex-row">
      {/* Main content */}
      <div
        className={`min-w-0 flex-1 p-4 space-y-6 lg:overflow-auto lg:p-6 transition-all ${showAiChat ? "pr-3" : ""}`}
      >
        {/* Header */}
        <div className="min-w-0 portal-page-header flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">Supplier Directory</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Find the right partner for your client’s next trip.
            </p>
          </div>
          <div className="min-w-0 flex items-center gap-2 self-start sm:self-auto">
            {!isAdmin && !businessStaffMode && (
              <Badge variant={agentStage === 1 ? "secondary" : "default"}>
                {agentStage === 1
                  ? "Stage 1"
                  : agentStage === 2
                    ? "Stage 2"
                    : "Stage 3"}
              </Badge>
            )}
            {!businessStaffMode && (
              <Button
                variant={showAiChat ? "default" : "outline"}
                size="sm"
                onClick={() => setShowAiChat(!showAiChat)}
                className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-2"
              >
                <MessageSquare className="h-4 w-4" />
                AI Chat
              </Button>
            )}
          </div>
        </div>

        <section
          className="portal-v2-section min-w-0 space-y-4 rounded-xl border bg-card p-4"
          aria-label="Find suppliers"
        >
          {/* Search area */}
          <div className="space-y-3">
            {/* Primary: name / keyword search — always visible when not in AI results mode */}
            {!aiResults && (
              <div className="min-w-0 portal-filters flex flex-col sm:flex-row gap-3">
                <div className="min-w-0 relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by supplier name..."
                    value={search}
                    onChange={e => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    className="pl-9"
                  />
                </div>
                <Select
                  value={category}
                  onValueChange={v => {
                    setCategory(v);
                    setPage(1);
                  }}
                >
                  <SelectTrigger
                    className="w-full sm:w-56"
                    aria-label="Supplier category"
                  >
                    <Tag className="h-4 w-4 mr-2 text-muted-foreground" />
                    <SelectValue placeholder="All supplier categories" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All supplier categories</SelectItem>
                    {categories?.map(cat => (
                      <SelectItem key={cat} value={cat}>
                        {cat}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!aiResults && (
              <>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto]">
                  <Select
                    value={travelType}
                    onValueChange={value => {
                      setTravelType(value);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Travel type">
                      <SelectValue placeholder="All travel types" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All travel types</SelectItem>
                      {travelTypes?.map(tag => (
                        <SelectItem key={tag} value={tag}>
                          {tag}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select
                    value={location}
                    onValueChange={value => {
                      setLocation(value);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Destination">
                      <SelectValue placeholder="All destinations" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All destinations</SelectItem>
                      {locations?.map(tag => (
                        <SelectItem key={tag} value={tag}>
                          {tag}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant={preferredOnly ? "default" : "outline"}
                    aria-pressed={preferredOnly}
                    onClick={() => {
                      setPreferredOnly(value => !value);
                      setPage(1);
                    }}
                  >
                    <Star className="mr-2 h-4 w-4" />
                    Preferred partners
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={
                      !search &&
                      category === "all" &&
                      travelType === "all" &&
                      location === "all" &&
                      !preferredOnly
                    }
                    onClick={() => {
                      setSearch("");
                      setCategory("all");
                      setTravelType("all");
                      setLocation("all");
                      setPreferredOnly(false);
                      setPage(1);
                    }}
                  >
                    Clear filters
                  </Button>
                </div>
                <div
                  className="flex min-w-0 flex-wrap gap-2"
                  aria-label="Browse supplier categories"
                >
                  <Button
                    size="sm"
                    variant={category === "all" ? "secondary" : "ghost"}
                    aria-pressed={category === "all"}
                    onClick={() => {
                      setCategory("all");
                      setPage(1);
                    }}
                  >
                    All suppliers
                  </Button>
                  {categories?.slice(0, 8).map(tag => (
                    <Button
                      key={tag}
                      size="sm"
                      variant={category === tag ? "secondary" : "ghost"}
                      aria-pressed={category === tag}
                      className="h-auto min-h-9 max-w-full whitespace-normal text-left"
                      onClick={() => {
                        setCategory(tag);
                        setPage(1);
                      }}
                    >
                      {tag}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Supplier category describes the business; travel type
                  describes the holiday. Travel-type tags are added by the JLT
                  team.
                </p>
              </>
            )}

            {/* AI Search — opt-in prompt (only shown when not already in AI mode) */}
            {!businessStaffMode && !showAiSearch && !aiResults && (
              <button
                onClick={() => setShowAiSearch(true)}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-primary transition-colors group w-full text-left"
              >
                <Sparkles className="h-4 w-4 text-primary/60 group-hover:text-primary shrink-0 transition-colors" />
                <span>
                  Don't know the name?{" "}
                  <span className="text-primary font-medium underline underline-offset-2">
                    Use AI Search
                  </span>{" "}
                  — describe the trip and AI will find the best suppliers
                </span>
              </button>
            )}

            {/* AI Search expanded panel */}
            {!businessStaffMode && (showAiSearch || aiResults) && (
              <div className="bg-gradient-to-r from-primary/5 to-primary/10 border border-primary/30 rounded-xl p-4 space-y-3">
                <div className="min-w-0 flex items-center justify-between">
                  <div className="min-w-0 flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-primary" />
                    <span className="text-sm font-semibold text-primary">
                      AI Search
                    </span>
                    <span className="text-xs text-muted-foreground hidden sm:inline">
                      — describe the trip and AI finds the best suppliers
                    </span>
                  </div>
                  {!aiResults && (
                    <button
                      onClick={() => setShowAiSearch(false)}
                      className="text-muted-foreground hover:text-foreground transition-colors p-1"
                      aria-label="Close AI search"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <div className="min-w-0 portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
                  <Input
                    placeholder='e.g. "luxury honeymoon Maldives" or "family safari Kenya budget £5k"'
                    value={aiQuery}
                    onChange={e => setAiQuery(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && runAiSearch()}
                    className="flex-1 bg-background"
                    autoFocus={showAiSearch && !aiResults}
                  />
                  <Button
                    onClick={runAiSearch}
                    disabled={!aiQuery.trim() || aiSearchLoading}
                    className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-2 shrink-0"
                  >
                    {aiSearchLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    Search
                  </Button>
                </div>
                {aiResults && (
                  <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-between flex-col items-stretch sm:flex-row sm:items-center">
                    <p className="text-sm text-muted-foreground italic">
                      {aiSearchSummary}
                    </p>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={clearAiSearch}
                      className="break-words max-w-full whitespace-normal h-auto min-h-9 gap-1 text-xs"
                    >
                      <X className="h-3 w-3" /> Back to name search
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Results count */}
          {!aiResults && data && (
            <p className="text-sm text-muted-foreground">
              {data.total} supplier{data.total !== 1 ? "s" : ""}
              {search ? ` matching "${search}"` : ""}
              {category !== "all" ? ` in ${category}` : ""}
              {travelType !== "all" ? ` · ${travelType}` : ""}
              {location !== "all" ? ` · ${location}` : ""}
              {preferredOnly ? " · Preferred partners only" : ""}
            </p>
          )}
        </section>
        <p className="text-xs text-muted-foreground">{stageDescription}</p>
        <div className="min-w-0 space-y-6">
          {!aiResults &&
            !search &&
            category === "all" &&
            travelType === "all" &&
            location === "all" &&
            !preferredOnly &&
            page === 1 &&
            !!preferredPartners?.length && (
              <section
                aria-label="Featured preferred partners"
                className="space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="inline-flex items-center gap-2 text-sm font-semibold">
                    <Star className="h-4 w-4 text-amber-600" />
                    Preferred partners
                  </h2>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPreferredOnly(true);
                      setPage(1);
                    }}
                  >
                    View all preferred partners
                  </Button>
                </div>
                <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {preferredPartners.slice(0, 3).map(supplier => (
                    <SupplierCard
                      key={supplier.id}
                      supplier={supplier as Supplier}
                      agentStage={agentStage}
                      onClick={() => setSelectedId(supplier.id)}
                    />
                  ))}
                </div>
              </section>
            )}
          <section
            className="portal-v2-main min-w-0 space-y-4"
            aria-label="Supplier results"
          >
            {/* AI Results grid */}
            {aiResults && (
              <>
                <p className="text-sm text-muted-foreground">
                  {aiResults.length} AI-matched supplier
                  {aiResults.length !== 1 ? "s" : ""}
                </p>
                {aiSearchLoading ? (
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div
                        key={i}
                        className="rounded-xl border border-border overflow-hidden"
                      >
                        <Skeleton className="h-32 w-full" />
                        <div className="p-3 space-y-2">
                          <Skeleton className="h-4 w-3/4" />
                          <Skeleton className="h-3 w-1/2" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : aiResults.length === 0 ? (
                  <div className="text-center py-16 text-muted-foreground">
                    <Sparkles className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p>No matching suppliers found for this query</p>
                    <Button
                      variant="link"
                      onClick={clearAiSearch}
                      className="break-words max-w-full whitespace-normal h-auto min-h-9 mt-2"
                    >
                      Browse all suppliers
                    </Button>
                  </div>
                ) : (
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {aiResults.map(supplier => (
                      <SupplierCard
                        key={supplier.id}
                        supplier={supplier as any}
                        agentStage={agentStage}
                        onClick={() => setSelectedId(supplier.id)}
                        relevanceNote={supplier.relevanceNote}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Regular grid */}
            {!aiResults && (
              <h2 className="text-sm font-semibold text-muted-foreground">
                All Suppliers
              </h2>
            )}
            {!aiResults && (
              <>
                {isLoading ? (
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {Array.from({ length: 24 }).map((_, i) => (
                      <div
                        key={i}
                        className="rounded-xl border border-border overflow-hidden"
                      >
                        <Skeleton className="h-32 w-full" />
                        <div className="p-3 space-y-2">
                          <Skeleton className="h-4 w-3/4" />
                          <Skeleton className="h-3 w-1/2" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : listError ? (
                  <p
                    role="alert"
                    className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm"
                  >
                    Supplier information could not be loaded. Please try again;
                    no supplier records have been changed.
                  </p>
                ) : data?.suppliers.length === 0 ? (
                  <div className="text-center py-16 text-muted-foreground">
                    <Building2 className="h-12 w-12 mx-auto mb-3 opacity-30" />
                    <p>No suppliers found</p>
                  </div>
                ) : (
                  <div className="min-w-0 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {data?.suppliers.map(supplier => (
                      <SupplierCard
                        key={supplier.id}
                        supplier={supplier as Supplier}
                        agentStage={agentStage}
                        onClick={() => setSelectedId(supplier.id)}
                      />
                    ))}
                  </div>
                )}

                {/* Pagination */}
                {data && data.totalPages > 1 && (
                  <div className="min-w-0 portal-action-row flex flex-wrap items-center justify-center gap-3 flex-col items-stretch sm:flex-row sm:items-center">
                    <Button
                      className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                      variant="outline"
                      size="sm"
                      onClick={() => setPage(p => Math.max(1, p - 1))}
                      disabled={page === 1}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="text-sm text-muted-foreground">
                      Page {page} of {data.totalPages}
                    </span>
                    <Button
                      className="h-auto min-h-9 max-w-full whitespace-normal break-words"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setPage(p => Math.min(data.totalPages, p + 1))
                      }
                      disabled={page === data.totalPages}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>

        {/* Supplier detail modal */}
        {selectedId !== null && (
          <SupplierModal
            key={selectedId}
            supplierId={selectedId}
            agentStage={agentStage}
            isAdmin={isAdmin}
            onClose={() => setSelectedId(null)}
            businessStaffMode={businessStaffMode}
          />
        )}
      </div>

      {/* AI Chat side panel */}
      {!businessStaffMode && showAiChat && (
        <div className="portal-panel flex h-[32rem] max-h-[calc(100dvh-2rem)] w-full min-w-0 shrink-0 flex-col border border-border bg-card lg:h-auto lg:w-80">
          <AiChatPanel
            onClose={() => setShowAiChat(false)}
            onSelectSupplier={id => {
              setSelectedId(id);
            }}
          />
        </div>
      )}
    </div>
  );
}
