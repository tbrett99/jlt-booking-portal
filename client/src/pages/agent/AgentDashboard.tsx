import { useMemo, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { AGENT_HOME_TILES, countAgentBookingActions, type AgentHomeTileKey } from "@shared/agent-home";
import { countAgentOpenRequests } from "@shared/agent-open-requests";
import { calendarDayWindow, expandCalendarOccurrences } from "@shared/calendar-occurrences";
import { CompetitionsWidget } from "@/components/CompetitionsWidget";
import { CampaignPromotion } from "@/components/academy-campaigns/CampaignPromotion";
import { Link } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  BookOpen,
  Building2,
  Calculator,
  Calendar,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FilePenLine,
  Plane,
  ReceiptText,
  RotateCcw,
  GraduationCap,
  Library,
  MessageSquare,
  Newspaper,
  Rocket,
  Sparkles,
  Users,
  Wallet,
  XCircle,
} from "lucide-react";
import { format } from "date-fns";

type TileTone = "mint" | "peach" | "lavender" | "sky";

const HOME_TILE_ICONS: Record<AgentHomeTileKey, React.ElementType> = {
  academy: GraduationCap,
  knowledge_base: Library,
  webinars: Calendar,
  suppliers: Building2,
  bookings: BookOpen,
  commissions: Wallet,
  community: Users,
  pricing: Calculator,
};

function HomeNavigationTile({
  title,
  description,
  icon: Icon,
  href,
  tone = "mint",
  comingSoon = false,
}: {
  title: string;
  description: string;
  icon: React.ElementType;
  href?: string;
  tone?: TileTone;
  comingSoon?: boolean;
}) {
  const tones = {
    mint: { background: "#f0fffb", border: "#a7f3e8", icon: "#047857" },
    peach: { background: "#fff7ed", border: "#fed7aa", icon: "#c2410c" },
    lavender: { background: "#f5f3ff", border: "#ddd6fe", icon: "#6d28d9" },
    sky: { background: "#eff6ff", border: "#bfdbfe", icon: "#1d4ed8" },
  } as const;
  const selectedTone = tones[tone];
  const content = (
    <div
      className={`group relative h-full rounded-2xl border p-4 text-left transition-all ${href ? "hover:-translate-y-0.5 hover:shadow-md" : "cursor-default"}`}
      style={{ background: selectedTone.background, borderColor: selectedTone.border }}
    >
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/80 shadow-sm" style={{ color: selectedTone.icon }}>
          <Icon size={19} />
        </div>
        <div className="min-w-0 flex-1 pr-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-sm font-bold text-foreground">{title}</h3>
            {comingSoon && <span className="rounded-full bg-[#E6F4F1] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#24343D]">Coming soon</span>}
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
        </div>
        {href ? <ChevronRight size={18} className="mt-1 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" /> : <Clock size={16} className="mt-1 shrink-0 text-muted-foreground" />}
      </div>
    </div>
  );
  return href ? <Link href={href}>{content}</Link> : content;
}

function AgentUpcomingEvents({ actorId }: { actorId?: number }) {
  const [range] = useState(() => {
    const now = new Date();
    const future = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);
    return { from: calendarDayWindow(now).start, to: calendarDayWindow(future).end };
  });
  const {
    data: events = [], isLoading, isFetching, isError, isFetchedAfterMount, refetch,
  } = trpc.calendar.listAgentEvents.useQuery(range, {
    enabled: Boolean(actorId),
    // The DTO includes actor-specific registration data. Never share this
    // homepage cache with another signed-in actor or show pre-mount data.
    queryKeyHashFn: (queryKey) => JSON.stringify(["agent-home-events", actorId, queryKey]),
    placeholderData: undefined,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 60_000,
  });
  const now = new Date();
  const upcoming = actorId && isFetchedAfterMount && !isError && !isLoading && !isFetching
    ? events
      .filter((event) => event.agentFacing === true && event.type === "event"
        && Number.isFinite(new Date(event.startDate).getTime())
        && Number.isFinite(new Date(event.endDate).getTime())
        && (!event.recurrenceEndDate || Number.isFinite(new Date(event.recurrenceEndDate).getTime())))
      .flatMap((event) => expandCalendarOccurrences(event, range.from, range.to))
      .filter((event) => event.occurrenceEnd >= now)
      .sort((a, b) => a.occurrenceStart.getTime() - b.occurrenceStart.getTime())
      .slice(0, 3)
    : [];

  return (
    <Card className="portal-panel portal-agent-home-secondary-card min-w-0">
      <CardHeader className="portal-agent-home-card-header pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Rocket size={17} className="text-[#047857]" /> Coming up</CardTitle>
        <p className="text-xs text-muted-foreground">Events in the next 60 days · UK time</p>
      </CardHeader>
      <CardContent className="portal-agent-home-card-body space-y-3">
        {actorId && isError ? (
          <div role="alert" className="space-y-2 text-sm text-muted-foreground">
            <p>We couldn&apos;t load upcoming events.</p>
            <Button size="sm" variant="outline" onClick={() => refetch()}>Retry events</Button>
          </div>
        ) : !actorId || isLoading || isFetching || !isFetchedAfterMount ? (
          <p role="status" className="text-sm text-muted-foreground">Loading upcoming events…</p>
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground">No upcoming events in the next 60 days.</p>
        ) : upcoming.map((event) => (
          <Link key={`${event.id}-${event.occurrenceStart.toISOString()}`} href="/events">
            <div className="flex items-start gap-3 rounded-xl border border-[#a7f3e8] bg-[#f0fffb] p-4 transition-colors hover:bg-[#e5fff9]">
              <div className="rounded-xl bg-white p-2 text-[#047857]"><Calendar size={18} /></div>
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-bold text-foreground">{event.title}</p>
                <time dateTime={event.occurrenceStart.toISOString()} className="mt-1 block text-xs leading-5 text-muted-foreground">
                  {new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long", year: "numeric" }).format(event.occurrenceStart)}
                  {event.allDay ? " · All day" : ` at ${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).format(event.occurrenceStart)}`}
                </time>
              </div>
              <ChevronRight size={16} className="mt-1 shrink-0 text-muted-foreground" />
            </div>
          </Link>
        ))}
        <Link href="/events" className="inline-flex items-center gap-1 text-xs font-semibold text-[#25736F]">View Events calendar <ArrowRight size={13} /></Link>
      </CardContent>
    </Card>
  );
}

export default function AgentDashboard() {
  const { user } = useAuth();
  const { data: bookings = [] } = trpc.bookings.myBookings.useQuery();
  const { data: notifications = [] } = trpc.notifications.myNotifications.useQuery();
  const { data: missingDocItems = [] } = trpc.reimbursements.myBookingsWithMissingDocs.useQuery();
  const { data: flightRequests = [] } = trpc.flightRequests.myRequests.useQuery();
  const { data: queriedTopUpRequests = [], isError: isTopUpRequestsError } = trpc.commissionClaims.myTopUpRequests.useQuery();
  const topUpRequests = isTopUpRequestsError ? [] : queriedTopUpRequests;
  const { data: unconfirmedUpdates = [], refetch: refetchUnconfirmed } = trpc.community.unconfirmedUpdates.useQuery();
  const { data: communityPosts = [] } = trpc.community.dashboardPosts.useQuery();
  const { data: unansweredThreads = [] } = trpc.notes.myUnansweredThreads.useQuery(undefined, { staleTime: 60_000 });
  const { data: academyActions = [] } = trpc.agentDevelopment.actions.mine.useQuery();
  const { data: myProfile } = trpc.crm.agentCrm.getMyProfile.useQuery();
  const {
    data: openRequestSummary,
    isLoading: isLoadingOpenRequests,
    isError: isOpenRequestsError,
    refetch: refetchOpenRequests,
  } = trpc.reimbursements.agentOutstandingSummary.useQuery();
  const confirmPost = trpc.community.confirm.useMutation({ onSuccess: () => refetchUnconfirmed() });
  const openOrbit = trpc.sso.generateToken.useMutation();

  const firstName = user?.name?.split(" ")[0] || "there";
  const commissionClaimable = bookings.filter((booking) => booking.currentStage === "Commission Claimable");
  const bookingQueries = bookings.filter((booking) => ["Query", "Reimb Docs Missing"].includes(booking.currentStage));
  const requiresPtsAction = bookings.filter(
    (booking) => booking.currentStage === "Creating own PTS file" && (!booking.ptsRef || !booking.finalSupplierPaymentDate),
  );
  const flightQueries = flightRequests.filter((request) => request.status === "query");
  const unreadNotifications = notifications.filter((notification) => !notification.isRead);
  const outstandingAcademyActions = (academyActions as any[]).filter((item) => ["assigned", "needs_revision"].includes(item.assignment.status));
  const bookingActionCount = countAgentBookingActions({
    bookingQueries: bookingQueries.length,
    ptsActions: requiresPtsAction.length,
    missingDocuments: missingDocItems.length,
    flightQueries: flightQueries.length,
    topUps: topUpRequests.length,
  });
  const openRequestCounts = {
    flightRequests: openRequestSummary?.flightRequests.length ?? 0,
    amendments: openRequestSummary?.amendments.length ?? 0,
    reimbursements: openRequestSummary?.reimbursements.length ?? 0,
    refunds: openRequestSummary?.refunds.length ?? 0,
    cancellations: openRequestSummary?.cancellations.length ?? 0,
  };
  const openRequestTotal = countAgentOpenRequests(openRequestCounts);
  const openRequestCards = [
    {
      key: "flight-requests",
      title: "Flight requests",
      count: openRequestCounts.flightRequests,
      icon: Plane,
      href: "/my-requests?type=flights",
      tone: "sky",
      emptyCopy: "No flight requests in progress",
    },
    {
      key: "amendments",
      title: "Amendments",
      count: openRequestCounts.amendments,
      icon: FilePenLine,
      href: "/my-requests?type=amendments",
      tone: "violet",
      emptyCopy: "No amendments in progress",
    },
    {
      key: "reimbursements",
      title: "Reimbursements",
      count: openRequestCounts.reimbursements,
      icon: ReceiptText,
      href: "/my-requests?type=reimbursements",
      tone: "amber",
      emptyCopy: "No reimbursements in progress",
    },
    {
      key: "refunds",
      title: "Refund requests",
      count: openRequestCounts.refunds,
      icon: RotateCcw,
      href: "/my-requests?type=refunds",
      tone: "rose",
      emptyCopy: "No refund requests in progress",
    },
    {
      key: "cancellations",
      title: "Cancellation requests",
      count: openRequestCounts.cancellations,
      icon: XCircle,
      href: "/my-requests?type=cancellations",
      tone: "rose",
      emptyCopy: "No cancellation requests in progress",
    },
  ] as const;

  const actionPreview = useMemo(() => [
    ...bookingQueries.map((booking) => ({ bookingId: booking.id, clientName: booking.clientName, label: "Booking query needs your reply" })),
    ...requiresPtsAction.map((booking) => ({ bookingId: booking.id, clientName: booking.clientName, label: "PTS details still needed" })),
    ...missingDocItems.map((item: any) => ({ bookingId: item.bookingId, clientName: item.clientName ?? `Booking #${item.bookingId}`, label: `${item.supplierName} document needed` })),
    ...flightQueries.map((request) => ({ bookingId: request.bookingId, clientName: request.clientName ?? `Booking #${request.bookingId}`, label: "Flight request query needs your reply" })),
    ...topUpRequests.map((request) => ({ bookingId: request.bookingId, clientName: request.booking?.clientName ?? "Commission file", label: "Top-up confirmation", href: `/commissions?tab=top-up&booking=${request.bookingId}` })),
  ].slice(0, 4), [bookingQueries, requiresPtsAction, missingDocItems, flightQueries, topUpRequests]);

  const featuredPost = communityPosts[0] as any | undefined;
  const smallerPosts = (communityPosts as any[]).slice(1, 4);

  const handleOpenOrbit = async () => {
    try {
      const { ssoUrl } = await openOrbit.mutateAsync();
      window.open(ssoUrl, "_blank", "noopener,noreferrer");
    } catch {
      toast.error("Could not open Orbit. Please try again.");
    }
  };

  return (
    <div className="portal-page portal-v2-page portal-agent-home mx-auto max-w-7xl space-y-5">
      <section className="portal-v2-hero flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#25736F]">Your JLT home</p>
          <h1 className="mt-1 text-2xl font-bold text-foreground sm:text-3xl">Welcome back, {firstName}</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Review your files, track requests and choose your next action.</p>
        </div>
        <div className="portal-action-row flex flex-wrap gap-2 flex-col items-stretch sm:flex-row sm:items-center">
          {myProfile?.orbitEnabled && (
            <Button onClick={handleOpenOrbit} disabled={openOrbit.isPending} className="gap-2 bg-[#25736F] font-semibold text-white hover:bg-[#1D5C59]">
              <ExternalLink size={15} />
              {openOrbit.isPending ? "Opening Orbit..." : "Open Orbit"}
            </Button>
          )}
          <Button
            asChild
            className="gap-2 bg-[#25736F] font-semibold text-white hover:bg-[#1D5C59]"
          >
            <Link href="/my-calls?book=1">
              <Calendar size={15} aria-hidden="true" /> Book a support call
            </Link>
          </Button>
          <Link href="/my-bookings">
            <Button variant="outline" className="gap-2 font-semibold"><BookOpen size={15} /> My bookings</Button>
          </Link>
        </div>
      </section>

      <CampaignPromotion placement="dashboard" />

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:items-start">
          <div>
            <h2 className="text-base font-bold text-foreground">Your attention</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">The things most worth looking at today.</p>
          </div>
          {topUpRequests.length > 0 && (
            <Button asChild size="sm" variant="outline" className="gap-2 font-medium">
              <Link href="/commissions?tab=top-up" aria-label={`Confirm a top-up — ${topUpRequests.length} open request${topUpRequests.length === 1 ? "" : "s"}`}>
                <Wallet size={14} aria-hidden="true" /> Confirm a top-up ({topUpRequests.length})
              </Link>
            </Button>
          )}
          {bookingActionCount === 0 && outstandingAcademyActions.length === 0 && unconfirmedUpdates.length === 0 && commissionClaimable.length === 0 && (
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700"><CheckCircle2 size={16} /> All caught up</span>
          )}
        </div>
        <div className="portal-home-attention min-w-0 grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
          <Link href="/my-bookings">
            <Card className={`portal-panel min-w-0 h-full border-l-4 transition-shadow hover:shadow-md ${bookingActionCount > 0 ? "border-l-orange-500" : "border-l-slate-300"}`}>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="rounded-xl bg-orange-100 p-2 text-orange-700"><AlertCircle size={18} /></div>
                <div className="min-w-0 flex-1"><p className="text-2xl font-bold">{bookingActionCount}</p><p className="text-xs font-medium text-muted-foreground">Booking action{bookingActionCount === 1 ? "" : "s"} to review</p></div>
                <ChevronRight size={17} className="text-muted-foreground" />
              </CardContent>
            </Card>
          </Link>
          <Link href="/commissions">
            <Card className={`portal-panel min-w-0 h-full border-l-4 transition-shadow hover:shadow-md ${commissionClaimable.length > 0 ? "border-l-[#25736F]" : "border-l-slate-300"}`}>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="rounded-xl bg-emerald-100 p-2 text-emerald-700"><Sparkles size={18} /></div>
                <div className="min-w-0 flex-1"><p className="text-2xl font-bold">{commissionClaimable.length}</p><p className="text-xs font-medium text-muted-foreground">Commission{commissionClaimable.length === 1 ? "" : "s"} ready to claim</p></div>
                <ChevronRight size={17} className="text-muted-foreground" />
              </CardContent>
            </Card>
          </Link>
          <Link href="/academy/actions">
            <Card className={`portal-panel min-w-0 h-full border-l-4 transition-shadow hover:shadow-md ${outstandingAcademyActions.length > 0 ? "border-l-[#00c9b4]" : "border-l-slate-300"}`}>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="rounded-xl bg-[#E6F4F1]/30 p-2 text-[#047857]"><ClipboardCheck size={18} /></div>
                <div className="min-w-0 flex-1"><p className="text-2xl font-bold">{outstandingAcademyActions.length}</p><p className="text-xs font-medium text-muted-foreground">Academy action{outstandingAcademyActions.length === 1 ? "" : "s"} to complete</p></div>
                <ChevronRight size={17} className="text-muted-foreground" />
              </CardContent>
            </Card>
          </Link>
          <Link href="/messages">
            <Card className={`portal-panel min-w-0 h-full border-l-4 transition-shadow hover:shadow-md ${unansweredThreads.length > 0 ? "border-l-violet-500" : "border-l-slate-300"}`}>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="rounded-xl bg-violet-100 p-2 text-violet-700"><MessageSquare size={18} /></div>
                <div className="min-w-0 flex-1"><p className="text-2xl font-bold">{unansweredThreads.length}</p><p className="text-xs font-medium text-muted-foreground">Message{unansweredThreads.length === 1 ? "" : "s"} to reply to</p></div>
                <ChevronRight size={17} className="text-muted-foreground" />
              </CardContent>
            </Card>
          </Link>
          <Link href="/community">
            <Card className={`portal-panel min-w-0 h-full border-l-4 transition-shadow hover:shadow-md ${unconfirmedUpdates.length > 0 ? "border-l-amber-500" : "border-l-slate-300"}`}>
              <CardContent className="flex items-center gap-3 p-4">
                <div className="rounded-xl bg-amber-100 p-2 text-amber-700"><Bell size={18} /></div>
                <div className="min-w-0 flex-1"><p className="text-2xl font-bold">{unconfirmedUpdates.length}</p><p className="text-xs font-medium text-muted-foreground">Business update{unconfirmedUpdates.length === 1 ? "" : "s"} to read</p></div>
                <ChevronRight size={17} className="text-muted-foreground" />
              </CardContent>
            </Card>
          </Link>
        </div>
      </section>

      <div className="portal-v2-workspace portal-home-workspace grid items-start gap-5">
        <div className="portal-v2-main min-w-0 space-y-5" aria-label="Booking work and actions">
        <Card className="portal-panel min-w-0">
          <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><AlertCircle size={17} className={bookingActionCount > 0 ? "text-orange-600" : "text-emerald-600"} /> Your next steps</CardTitle><p className="text-xs text-muted-foreground">Files requiring your attention</p></CardHeader>
          <CardContent>
            {actionPreview.length > 0 ? <div className="space-y-2">{actionPreview.map((item, index) => <Link key={`${item.bookingId}-${index}`} href={"href" in item && typeof item.href === "string" ? item.href : `/bookings/${item.bookingId}`}><div className="flex items-center gap-3 rounded-xl border border-orange-100 bg-orange-50/60 p-3 transition-colors hover:bg-orange-50"><div className="rounded-lg bg-orange-100 p-1.5 text-orange-700"><AlertCircle size={15} /></div><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-foreground">{item.clientName}</p><p className="mt-0.5 text-xs text-muted-foreground">{item.label}</p></div><ChevronRight size={16} className="text-muted-foreground" /></div></Link>)}<Link href="/my-bookings"><Button variant="ghost" size="sm" className="mt-1 gap-1 px-0 text-xs">View all booking actions <ArrowRight size={13} /></Button></Link></div> : <div className="rounded-xl bg-emerald-50 p-4"><div className="flex items-center gap-2 text-emerald-800"><CheckCircle2 size={18} /><p className="font-semibold">No booking actions are waiting for you.</p></div><p className="mt-1 text-sm text-emerald-700">We&apos;ll keep this area up to date whenever a file needs your input.</p></div>}
          </CardContent>
        </Card>
      {outstandingAcademyActions.length > 0 && (
        <section className="portal-panel portal-home-academy-actions min-w-0 rounded-xl border border-[#B6DDD8] bg-white p-4 shadow-sm">
          <div className="mb-3 flex flex-wrap items-start gap-3">
            <div className="rounded-xl bg-white p-2 text-[#047857]"><ClipboardCheck size={18} /></div>
            <div className="min-w-0 flex-1"><h2 className="font-bold text-foreground">Your Academy actions need attention</h2><p className="mt-0.5 text-sm text-muted-foreground">Complete the requested evidence or update anything returned by the JLT team.</p></div>
            <Link href="/academy/actions"><Button size="sm" className="shrink-0 bg-[#047857] text-white hover:bg-[#065f46]">Open actions</Button></Link>
          </div>
          <div className="min-w-0 grid gap-2 sm:grid-cols-1">
            {outstandingAcademyActions.slice(0, 4).map((item) => <Link key={item.assignment.id} href="/academy/actions"><div className="flex items-center gap-3 rounded-xl border border-[#a7f3e8] bg-white/90 p-3 transition-colors hover:bg-white"><div className="rounded-lg bg-[#E6F4F1]/30 p-1.5 text-[#047857]"><ClipboardCheck size={15} /></div><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-foreground">{item.plan.title}</p><p className="mt-0.5 text-xs text-muted-foreground">{item.assignment.status === "needs_revision" ? "JLT has requested an update" : item.plan.dueAt ? `Due ${format(new Date(item.plan.dueAt), "d MMMM")}` : "Open to complete"}</p></div><ChevronRight size={16} className="text-muted-foreground" /></div></Link>)}
          </div>
        </section>
      )}
      <section className="portal-v2-section portal-home-requests p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
          <div className="flex items-start gap-3">
            <div className={`rounded-xl p-2.5 ${openRequestTotal > 0 ? "bg-[#70FFE8]/35 text-[#047857]" : "bg-slate-100 text-slate-600"}`}><ClipboardCheck size={19} /></div>
            <div>
              <h2 className="text-base font-bold text-foreground">Requests in progress</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">Track every flight, amendment, reimbursement, refund and cancellation request that JLT is still working on.</p>
            </div>
          </div>
          {!isLoadingOpenRequests && !isOpenRequestsError && <Link href="/my-requests" className={`rounded-full px-3 py-1 text-sm font-bold transition-opacity hover:opacity-85 ${openRequestTotal > 0 ? "bg-[#047857] text-white" : "bg-emerald-100 text-emerald-800"}`}>{openRequestTotal === 0 ? "All up to date" : `${openRequestTotal} open`}</Link>}
        </div>

        {isLoadingOpenRequests ? (
          <div className="min-w-0 grid gap-2">{Array.from({ length: 5 }).map((_, index) => <div key={index} className="h-24 animate-pulse rounded-xl border bg-muted/45" />)}</div>
        ) : isOpenRequestsError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 max-sm:flex-col max-sm:items-start"><span>We couldn&apos;t load your request progress. No request records have been removed.</span><Button size="sm" variant="outline" onClick={() => refetchOpenRequests()}>Retry</Button></div>
        ) : (
          <div className="min-w-0 grid gap-2">
            {openRequestCards.map(({ key, title, count, icon: Icon, href, tone, emptyCopy }) => {
              const styles = {
                sky: { background: "#eff6ff", border: "#bfdbfe", icon: "#1d4ed8" },
                violet: { background: "#f5f3ff", border: "#ddd6fe", icon: "#6d28d9" },
                amber: { background: "#fffbeb", border: "#fde68a", icon: "#b45309" },
                rose: { background: "#fff1f2", border: "#fecdd3", icon: "#be123c" },
              } as const;
              const style = styles[tone];
              return <Link key={key} href={href}><div className="portal-home-request-row group rounded-lg border p-3 transition-colors hover:shadow-sm" style={{ background: style.background, borderColor: style.border }}><div className="flex items-center gap-2.5"><div className="rounded-lg bg-white/80 p-2 shadow-sm" style={{ color: style.icon }}><Icon size={16} /></div><div className="min-w-0 flex-1"><p className="text-2xl font-bold text-foreground">{count}</p><p className="mt-0.5 text-sm font-bold leading-4 text-foreground">{title}</p><p className="mt-1 text-[11px] leading-4 text-muted-foreground">{count === 0 ? emptyCopy : "Open to see the latest status"}</p></div><ChevronRight size={16} className="mt-1 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" /></div></div></Link>;
            })}
          </div>
        )}
      </section>

        </div>
        <aside className="portal-v2-rail min-w-0 space-y-5" aria-label="Community, learning and support">
          <section className="portal-v2-section p-4 sm:p-5" aria-labelledby="agent-commission-glance-title">
            <h2 id="agent-commission-glance-title" className="flex items-center gap-2 text-base font-bold"><Wallet size={18} className="text-[#25736F]" /> Commission at a glance</h2>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div><p className="text-2xl font-bold">{commissionClaimable.length} booking{commissionClaimable.length === 1 ? "" : "s"}</p><p className="mt-1 text-sm text-muted-foreground">Ready to claim</p></div>
              <Link href="/commissions" className="inline-flex items-center gap-1 text-xs font-semibold text-[#25736F]">View my commissions <ArrowRight size={13} /></Link>
            </div>
            <div className="mt-4 border-t pt-3"><Link href="/commission-timeline" className="inline-flex items-center gap-1 text-xs font-semibold text-[#25736F]">View review timeline <ArrowRight size={13} /></Link><p className="mt-2 text-xs leading-5 text-muted-foreground">Review follows the final supplier payment date. It is not a payment date.</p></div>
          </section>
          <section className="portal-v2-section p-4 sm:p-5" aria-labelledby="agent-keep-learning-title">
            <h2 id="agent-keep-learning-title" className="flex items-center gap-2 text-base font-bold"><GraduationCap size={18} className="text-[#25736F]" /> Keep learning</h2>
            <p className="mt-3 text-lg font-semibold">JLT Academy</p><p className="mt-1 text-sm text-muted-foreground">Continue your learning and view assigned actions.</p>
            <div className="mt-3 flex flex-wrap gap-3"><Link href="/academy"><Button size="sm" className="bg-[#25736F] text-white hover:bg-[#1D5C59]">Open Academy</Button></Link><Link href="/academy/actions" className="inline-flex items-center gap-1 text-xs font-semibold text-[#25736F]">View learning actions <ArrowRight size={13} /></Link></div>
          </section>
      {unconfirmedUpdates.length > 0 && (
        <section className="portal-panel min-w-0 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 shadow-sm">
          <div className="mb-3 flex items-start gap-3">
            <div className="rounded-xl bg-amber-200 p-2 text-amber-800"><AlertCircle size={18} /></div>
            <div><h2 className="font-bold text-amber-900">Important business update{unconfirmedUpdates.length === 1 ? "" : "s"}</h2><p className="mt-0.5 text-sm text-amber-800">Please read and confirm these updates so nothing is missed.</p></div>
          </div>
          <div className="min-w-0 grid gap-2">
            {(unconfirmedUpdates as any[]).slice(0, 3).map((update) => (
              <div key={update.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white/90 p-3 max-sm:flex-col max-sm:items-start">
                <div className="min-w-0"><p className="text-sm font-semibold text-foreground">{update.title}</p><p className="mt-0.5 text-xs text-muted-foreground">Posted {format(new Date(update.createdAt), "d MMMM")}</p></div>
                <div className="portal-action-row flex gap-2 flex-col items-stretch sm:flex-row sm:items-center"><Link href={`/community?postId=${update.id}`}><Button size="sm" variant="outline">Read</Button></Link><Button size="sm" onClick={() => confirmPost.mutate({ postId: update.id })} disabled={confirmPost.isPending} className="bg-amber-500 text-white hover:bg-amber-600"><CheckCircle2 size={14} className="mr-1" />Confirm</Button></div>
              </div>
            ))}
          </div>
        </section>
      )}
          <section className="portal-v2-section space-y-3 p-4" aria-labelledby="agent-support-title">
            <h2 id="agent-support-title" className="text-base font-bold">Support</h2>
            <div className="flex flex-wrap gap-2">
          <Link href="/messages">
            <Button variant="outline" className="gap-2 font-semibold"><MessageSquare size={15} /> Message support</Button>
          </Link>

            </div>
          </section>
        </aside>
      </div>
      <section>
        <div className="mb-3"><h2 className="text-base font-bold text-foreground">Quick access</h2><p className="mt-0.5 text-sm text-muted-foreground">Training, tools, supplier support and the places to grow your business.</p></div>
        <div className="portal-home-quick-access min-w-0 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {AGENT_HOME_TILES.map(({ key, ...tile }) => (
            <HomeNavigationTile key={key} {...tile} icon={HOME_TILE_ICONS[key]} />
          ))}
        </div>
      </section>

      <section className="portal-home-secondary portal-agent-home-secondary portal-v2-section" aria-labelledby="agent-more-jlt-title">
        <div className="portal-v2-section-head portal-agent-home-secondary-header"><h2 id="agent-more-jlt-title" className="text-base font-bold">More from JLT — news, events and competitions</h2></div>
        <div className="portal-v2-section-body grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <Card className="portal-panel portal-agent-home-secondary-card min-w-0 overflow-hidden">
          <CardHeader className="portal-agent-home-card-header border-b bg-[#FFF6ED]/65 pb-4">
            <div className="flex items-start justify-between gap-3 max-sm:flex-col max-sm:items-start">
              <div><CardTitle className="flex items-center gap-2 text-base"><Newspaper size={17} className="text-[#c2410c]" /> What&apos;s happening at JLT</CardTitle><p className="mt-1 text-sm font-normal text-muted-foreground">Business news, supplier updates, agent wins and what&apos;s coming up.</p></div>
              <Link href="/community"><Button variant="ghost" size="sm" className="gap-1 text-xs">View all <ArrowRight size={13} /></Button></Link>
            </div>
          </CardHeader>
          <CardContent className="portal-agent-home-card-body portal-agent-home-news-body">
            {featuredPost ? (
              <Link href={`/community?postId=${featuredPost.id}`}>
                <div className="border-b py-4 transition-colors hover:bg-muted/35">
                  <span className="inline-flex rounded-full bg-[#E6F4F1]/40 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-[#065f46]">{featuredPost.category ?? "JLT update"}</span>
                  <h3 className="mt-3 text-lg font-bold text-foreground">{featuredPost.title}</h3>
                  <p className="mt-2 text-sm text-muted-foreground">Posted {format(new Date(featuredPost.createdAt), "d MMMM yyyy")}</p>
                </div>
              </Link>
            ) : (
              <div className="py-4 text-sm text-muted-foreground">New JLT updates will appear here.</div>
            )}
            {smallerPosts.length > 0 && <div className="divide-y">{smallerPosts.map((post) => <Link key={post.id} href={`/community?postId=${post.id}`}><div className="flex items-center gap-3 py-3 transition-colors hover:bg-muted/35"><span className="text-lg">{post.category === "Agent Win" ? "🏆" : post.category === "Events" ? "🎉" : post.category === "Supplier News & Deals" ? "✈️" : "📢"}</span><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-foreground">{post.title}</p><p className="mt-0.5 text-xs text-muted-foreground">{post.category} · {format(new Date(post.createdAt), "d MMM")}</p></div><ChevronRight size={16} className="text-muted-foreground" /></div></Link>)}</div>}
          </CardContent>
        </Card>

          <AgentUpcomingEvents key={user?.id ?? "anonymous"} actorId={user?.id} />
          <div className="portal-agent-home-secondary-card min-w-0"><CompetitionsWidget /></div>
        </div>
      </section>

      <div className={`grid items-start gap-4 ${myProfile?.orbitEnabled ? "lg:grid-cols-2" : ""}`} aria-label="Portal and Orbit context">
      <Link href="/roadmap">
        <div className="group flex items-center gap-3 rounded-2xl border border-violet-200 bg-violet-50/55 px-4 py-3 transition-all hover:-translate-y-0.5 hover:shadow-sm">
          <div className="rounded-xl bg-white p-2 text-violet-700"><Rocket size={17} /></div>
          <div className="min-w-0 flex-1"><p className="text-sm font-bold text-foreground">Orbit roadmap</p><p className="mt-0.5 text-xs text-muted-foreground">See what&apos;s planned for the Portal and Orbit transition, and share an idea that would help your business.</p></div>
          <ChevronRight size={17} className="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </div>
      </Link>

      {myProfile?.orbitEnabled && <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#a7f3e8] bg-[#f0fffb] px-5 py-4 max-sm:flex-col max-sm:items-start"><div className="flex min-w-0 items-center gap-3"><div className="rounded-xl bg-white p-2 text-[#047857]"><ExternalLink size={17} /></div><div><p className="text-sm font-bold text-foreground">Orbit is your live booking system</p><p className="mt-0.5 text-xs text-muted-foreground">Use Orbit to make and manage live bookings. Use this Portal for support, requests and your JLT resources.</p></div></div><Button onClick={handleOpenOrbit} disabled={openOrbit.isPending} variant="outline" className="shrink-0 border-[#B6DDD8] bg-white">{openOrbit.isPending ? "Opening..." : "Open Orbit"}</Button></div>}

      </div>
      {unreadNotifications.length > 0 && <p className="text-center text-xs text-muted-foreground">You also have {unreadNotifications.length} unread notification{unreadNotifications.length === 1 ? "" : "s"} in the bell at the top of the page.</p>}
    </div>
  );
}
