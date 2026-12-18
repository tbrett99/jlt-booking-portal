import { Link } from "wouter";
import { BookOpenCheck, CalendarDays, CheckCircle2, Clock3, GraduationCap, LockKeyhole, PlayCircle, Sparkles, ArrowRight, AlertTriangle, ClipboardCheck } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useViewMode } from "@/contexts/ViewModeContext";
import { AcademySocialMediaAccessPreparation } from "@/components/AcademySocialMediaAccessPreparation";

type FirstClassCatalogueCourse = {
  id: number;
  title: string;
  summary: string | null;
  coverImageUrl: string | null;
  accessState: "upgrade_required" | "not_enrolled";
};

function FirstClassCatalogue({ courses }: { courses: FirstClassCatalogueCourse[] }) {
  if (!courses.length) return null;
  return <section aria-label="First Class training catalogue">
    <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Explore learning</p>
    <h2 className="mt-1 text-xl font-bold">First Class training</h2>
    <div className="min-w-0 mt-3 grid gap-4 lg:grid-cols-2">
      {courses.map(course => <article key={course.id} className="min-w-0 portal-panel overflow-hidden rounded-2xl border bg-card text-card-foreground">
        {course.coverImageUrl && <img src={course.coverImageUrl} alt="" loading="lazy" className="h-36 w-full object-cover" />}
        <div className="p-5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground"><LockKeyhole size={13} aria-hidden="true" /> First Class members only</span>
          <h3 className="mt-3 font-semibold leading-5">{course.title}</h3>
          {course.summary && <p className="mt-2 text-sm text-muted-foreground">{course.summary}</p>}
          <p className="mt-3 text-sm leading-6 text-muted-foreground">{course.accessState === "upgrade_required"
            ? "First Class training is included with First Class memberships. Contact support to upgrade."
            : "Your First Class membership includes this training. Contact support for enrolment."}</p>
          <a href="mailto:support@thejltgroup.co.uk" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">{course.accessState === "upgrade_required" ? "Contact support to upgrade" : "Contact support for enrolment"} <ArrowRight size={15} aria-hidden="true" /></a>
        </div>
      </article>)}
    </div>
  </section>;
}

function formatDate(value: Date | string | null | undefined) {
  if (!value) return null;
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export default function AcademyHome() {
  const { isAgentView } = useViewMode();
  const agentHome = trpc.academy.agent.home.useQuery(undefined, {
    enabled: !isAgentView,
    refetchOnWindowFocus: "always",
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const previewHome = trpc.academy.agent.previewHome.useQuery(undefined, { enabled: isAgentView });
  const isLoading = isAgentView ? previewHome.isLoading : agentHome.isLoading;
  const error = isAgentView ? previewHome.error : agentHome.error;
  // Failed access refreshes must not leave cached enrolments in the learner view.
  const data = error ? undefined : isAgentView ? previewHome.data : agentHome.data;
  const firstClassCourses = (data as { firstClassCourses?: FirstClassCatalogueCourse[] } | undefined)?.firstClassCourses ?? [];
  const hasSocialMediaAccess = !isAgentView && !error && !!agentHome.data?.hasSocialMediaAccess;
  const needsSocialMediaEnrollment = !isAgentView && !error && !!agentHome.data?.needsSocialMediaEnrollment;
  const socialMediaPreparation = needsSocialMediaEnrollment && agentHome.data
    ? <AcademySocialMediaAccessPreparation key={agentHome.data.learnerId} agentId={agentHome.data.learnerId} /> : null;
  const myActions = trpc.agentDevelopment.actions.mine.useQuery(undefined, { enabled: !isAgentView && !!data?.hasAccess });
  const courseHref = (courseId: number, enrollmentId: number) => isAgentView ? `/academy/preview/course/${courseId}` : `/academy/course/${enrollmentId}`;

  if (isLoading) {
    return <div className="space-y-5 animate-pulse"><div className="h-32 rounded-2xl bg-muted" /><div className="h-48 rounded-2xl bg-muted" /></div>;
  }
  if (error) {
    return <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-6"><h1 className="font-semibold">Academy could not be loaded</h1><p className="mt-1 text-sm text-muted-foreground">Please refresh the page or contact support if the issue continues.</p></div>;
  }

  if (!data || (!data.hasAccess && !hasSocialMediaAccess)) {
    return (
      <div className="portal-page mx-auto max-w-3xl space-y-6 py-4">
        {socialMediaPreparation}
        <div className="min-w-0 portal-panel rounded-3xl border border-border bg-card p-5 shadow-sm text-center sm:p-8">
          <div className="min-w-0 mx-auto flex size-14 items-center justify-center rounded-2xl bg-secondary text-foreground"><LockKeyhole size={26} /></div>
          <p className="mt-5 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">JLT Academy</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">Your learning space is almost ready</h1>
          <p className="mx-auto mt-3 max-w-xl text-muted-foreground">Your Academy access is approved by the JLT team once your onboarding is complete. Once approved, your assigned pathway and learning progress will appear here.</p>
          <a href="mailto:support@thejltgroup.co.uk" className="mt-6 inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground">Contact JLT Support <ArrowRight size={16} /></a>
        </div>
        <FirstClassCatalogue courses={firstClassCourses} />
      </div>
    );
  }

  const active = data.enrolments.filter((enrolment) => !["completed", "waived"].includes(enrolment.status));
  const completed = data.enrolments.filter((enrolment) => ["completed", "waived"].includes(enrolment.status));
  const continueItem = active.find((enrolment) => enrolment.nextLesson) ?? active[0];

  return (
    <div className="portal-page portal-v2-page mx-auto max-w-7xl space-y-5">
      <section className="min-w-0 portal-page-header portal-panel overflow-hidden rounded-2xl border border-border bg-card p-5 text-foreground shadow-sm md:p-6">
        <div className="max-w-3xl">
          <div className="min-w-0 flex items-center gap-2 text-sm font-semibold text-primary"><GraduationCap size={18} /> JLT Academy</div>
          <h1 className="mt-3 text-2xl font-bold tracking-tight md:text-3xl">Practical learning for confident travel experts.</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground md:text-base">Follow your pathway, keep essential knowledge close to hand, and build the confidence to look after your clients brilliantly.</p>
          {continueItem ? (
            <Link href={courseHref(continueItem.course.id, continueItem.id)} className="mt-6 inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground transition hover:bg-primary/90">
              <PlayCircle size={17} /> {continueItem.nextLesson ? `Continue: ${continueItem.nextLesson.title}` : `Open ${continueItem.course.title}`} <ArrowRight size={16} />
            </Link>
          ) : completed.length ? (
            <div className="mt-5">
              <p className="text-sm text-muted-foreground">Your completed courses are available below whenever you want to recap.</p>
              <Link href={courseHref(completed[0].course.id, completed[0].id)} className="mt-3 inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground transition hover:bg-primary/90">
                <BookOpenCheck size={17} /> Revisit: {completed[0].course.title} <ArrowRight size={16} />
              </Link>
            </div>
          ) : (
            <div className="min-w-0 mt-6 inline-flex items-center gap-2 rounded-lg bg-secondary px-4 py-2.5 text-sm font-medium text-muted-foreground"><Sparkles size={17} /> Your team will assign learning here when it is ready.</div>
          )}
        </div>
      </section>

      {isAgentView && <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"><span className="font-semibold">Academy preview:</span> this is the agent-style view of every draft and published course. Draft content remains private to staff; nothing viewed, acknowledged or submitted here is recorded against Max Kelly or any agent.</div>}
      {socialMediaPreparation}
      {!isAgentView && <Link href="/academy/campaigns" className="portal-panel flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-4 text-sm font-semibold text-primary hover:bg-secondary/40"><span>Academy campaigns</span><span>Choose a business-growth challenge <ArrowRight className="inline" size={15} aria-hidden="true" /></span></Link>}
      {!isAgentView && !data.hasAccess && hasSocialMediaAccess && <p className="rounded-2xl border bg-secondary px-4 py-3 text-sm text-muted-foreground">Social Media Academy is available to you now. Your other Academy pathways remain subject to the JLT team’s usual onboarding approval.</p>}

      <div className={`portal-learning-workspace grid min-w-0 gap-6 ${active.length > 0 || firstClassCourses.length > 0 ? "lg:grid-cols-[minmax(0,1fr)_320px]" : ""}`}>
      <div className="portal-v2-main min-w-0 space-y-6" aria-label="Your learning pathway">
      {active.length > 0 && (
        <section>
          <div className="min-w-0 portal-page-header mb-3 flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Your pathway</p><h2 className="mt-1 text-xl font-bold">Keep moving forward</h2></div><span className="text-sm text-muted-foreground">{active.length} active {active.length === 1 ? "course" : "courses"}</span></div>
          <div className="min-w-0 grid gap-4 xl:grid-cols-2">
            {active.map((item) => (
              <article key={item.id} className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
                <div className="min-w-0 flex items-start gap-4">
                  <div className="min-w-0 flex size-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground"><BookOpenCheck size={21} /></div>
                  <div className="min-w-0 flex-1"><div className="min-w-0 flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold leading-5">{item.course.title}</h3><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${isAgentView && item.course.status === "draft" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>{isAgentView && item.course.status === "draft" ? "Draft preview" : "Published"}</span>{item.isOverdue && <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700"><AlertTriangle size={12} /> Due</span>}</div><p className="mt-1 text-sm text-muted-foreground line-clamp-2">{item.course.summary || "Your JLT learning pathway."}</p></div>
                </div>
                <div className="mt-5"><div className="min-w-0 mb-1.5 flex items-center justify-between text-xs"><span className="font-medium">{item.progress.completedRequiredLessons} of {item.progress.requiredLessons} required lessons</span><span className="font-bold">{item.progress.percentage}%</span></div><div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${item.progress.percentage}%` }} /></div></div>
                {"nextReleaseLabel" in item && typeof item.nextReleaseLabel === "string" && item.nextReleaseLabel && <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><CalendarDays size={13} aria-hidden="true" /> Next module available {item.nextReleaseLabel}</p>}
                <div className="min-w-0 portal-action-row mt-4 flex flex-wrap items-center justify-between gap-3 flex-col items-stretch sm:flex-row sm:items-center"><span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Clock3 size={13} /> {item.dueDate ? `Due ${formatDate(item.dueDate)}` : "No set deadline"}</span><Link href={courseHref(item.course.id, item.id)} className="inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline">Open course <ArrowRight size={15} /></Link></div>
              </article>
            ))}
          </div>
        </section>
      )}

      <FirstClassCatalogue courses={firstClassCourses} />
      </div>
      <aside className="portal-v2-rail min-w-0 space-y-4" aria-label="Learning actions and record">
      {!isAgentView && data?.hasAccess && <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm"><div className="min-w-0 portal-action-row flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"><div className="flex min-w-0 gap-3"><div className="min-w-0 flex size-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground"><ClipboardCheck size={21} /></div><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Put learning into practice</p><h2 className="mt-1 text-xl font-bold">Academy Actions</h2><p className="mt-1 text-sm text-muted-foreground">{myActions.isLoading ? "Loading your actions…" : `${myActions.data?.filter((item: any) => item.assignment.status !== "completed").length ?? 0} current action${(myActions.data?.filter((item: any) => item.assignment.status !== "completed").length ?? 0) === 1 ? "" : "s"} to complete.`}</p></div></div><Link href="/academy/actions" className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-primary hover:underline">Open actions <ArrowRight size={15} /></Link></div></section>}

        <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
          <div className="min-w-0 flex items-center justify-between"><div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Live learning</p><h2 className="mt-1 text-xl font-bold">Upcoming sessions</h2></div><CalendarDays className="text-muted-foreground" size={22} /></div>
          {data.upcomingSessions.length ? <div className="mt-4 divide-y">{data.upcomingSessions.slice(0, 4).map((session) => <div key={session.id} className="min-w-0 flex items-center gap-3 py-3 first:pt-0"><div className="w-14 shrink-0 rounded-lg bg-[#FFF6ED] px-2 py-2 text-center text-xs font-semibold text-foreground"><div>{new Date(session.startDate).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</div><div className="mt-0.5 font-normal text-muted-foreground">{new Date(session.startDate).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</div></div><div className="min-w-0 flex-1"><p className="font-medium leading-5">{session.title}</p><p className="mt-0.5 text-xs text-muted-foreground">{session.eventCategory === "supplier_event" ? "Supplier session" : session.eventCategory === "webinar" ? "Webinar" : "Training"} · {session.duration ?? 60} min</p></div>{session.eventUrl ? <a href={session.eventUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-primary hover:underline">Join / RSVP</a> : <Link href="/events" className="text-xs font-semibold text-primary hover:underline">View</Link>}</div>)}</div> : <div className="mt-4 rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground">No upcoming Academy sessions are scheduled. Training and supplier events will appear here automatically.</div>}
          <Link href="/events" className="mt-4 inline-flex text-sm font-semibold text-primary hover:underline">Open events calendar <ArrowRight className="ml-1" size={15} /></Link>
        </section>

        <section className="min-w-0 portal-panel rounded-2xl border bg-card p-5 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Your record</p><h2 className="mt-1 text-xl font-bold">Completed learning</h2>
          {completed.length ? <>
            <p className="mt-2 text-sm text-muted-foreground">Revisit the course content whenever you need a refresher. Your completion record stays unchanged.</p>
            <div className="mt-4 space-y-3">{completed.map((item) => <div key={item.id} className="min-w-0 portal-action-row flex flex-wrap items-center gap-3 rounded-xl bg-emerald-50/70 p-3 flex-col items-stretch sm:flex-row sm:items-center">
              <CheckCircle2 className="shrink-0 text-emerald-600" size={18} />
              <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{item.course.title}</p><p className="mt-0.5 text-xs text-emerald-700">{item.status === "waived" ? "Completion waived by JLT" : `Completed ${formatDate(item.completedAt)}`}</p></div>
              <Link href={courseHref(item.course.id, item.id)} aria-label={`Revisit course: ${item.course.title}`} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-sm font-semibold text-emerald-800 transition hover:bg-emerald-100">Revisit course <ArrowRight size={15} /></Link>
            </div>)}</div>
          </> : <div className="mt-4 rounded-xl bg-muted/50 p-4 text-sm text-muted-foreground">Completed courses will be retained here as part of your learning record.</div>}
        </section>
      </aside>
      </div>
    </div>
  );
}
