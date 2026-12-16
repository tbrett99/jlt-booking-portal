import {
  lazy,
  Suspense,
  createContext,
  useContext,
  useEffect,
  useState,
} from "react";
import { Link, Route, Switch, useLocation } from "wouter";
import {
  ArrowLeft,
  BookOpen,
  ClipboardCheck,
  Loader2,
  Menu,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import NotFound from "@/pages/NotFound";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

const Instructor = lazy(() => import("./StaffInstructor"));
const Engagement = lazy(() => import("./StaffEngagement"));
const Calls = lazy(() => import("./StaffCalls"));
const Holidays = lazy(() => import("./StaffHolidays"));
export type StaffAuthority = {
  instructor: boolean;
  engagement: boolean;
  courseIds: number[];
  schemaAvailable: boolean;
};
const denied: StaffAuthority = {
  instructor: false,
  engagement: false,
  courseIds: [],
  schemaAvailable: false,
};
const Authority = createContext<StaffAuthority>(denied);
export function useStaffAuthority() {
  return useContext(Authority);
}

// A capability lookup is not an admin-view switch and never changes users.role.
export function useStaffAccess(enabled = true) {
  const { user } = useAuth();
  const eligible =
    enabled &&
    user?.role === "agent" &&
    user.portalStatus === "active" &&
    user.isActive &&
    !user.mustChangePassword;
  const query = trpc.staffAccess.mine.useQuery(undefined, {
    enabled: !!eligible,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const access =
    eligible && !query.error && query.data?.schemaAvailable
      ? query.data
      : denied;
  return { ...query, access, eligible: !!eligible };
}

export function StaffNotice({
  title,
  children,
  retry,
}: {
  title: string;
  children?: React.ReactNode;
  retry?: () => void;
}) {
  return (
    <section className="portal-panel min-w-0 rounded-xl border bg-card p-6 text-card-foreground">
      <h2 className="font-semibold">{title}</h2>
      {children && (
        <div className="mt-2 text-sm leading-6 text-muted-foreground">
          {children}
        </div>
      )}
      {retry && (
        <Button className="mt-4" variant="outline" onClick={retry}>
          Try again
        </Button>
      )}
    </section>
  );
}
export function StaffQueryState({
  query,
  empty,
  children,
}: {
  query: {
    isLoading: boolean;
    error: { message: string } | null;
    refetch: () => unknown;
  };
  empty?: boolean;
  children: React.ReactNode;
}) {
  if (query.isLoading)
    return (
      <p
        role="status"
        className="portal-action-row flex items-center gap-2 py-6 text-sm text-muted-foreground"
      >
        <Loader2 className="animate-spin" size={16} />
        Loading workspace records…
      </p>
    );
  if (query.error)
    return (
      <StaffNotice
        title="Records could not be loaded"
        retry={() => void query.refetch()}
      >
        {query.error.message}
      </StaffNotice>
    );
  if (empty)
    return (
      <StaffNotice title="No records to show">
        There are no matching records in your permitted workspace.
      </StaffNotice>
    );
  return <>{children}</>;
}
export function StaffMutationError({
  error,
}: {
  error?: { message: string } | null;
}) {
  return error ? (
    <p
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
    >
      {error.message} Your draft is retained. Refresh the record if access or
      its status has changed before trying again.
    </p>
  ) : null;
}
export function StaffField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block min-w-0 space-y-1.5 break-words text-sm font-medium">
      <span>{label}</span>
      {children}
    </label>
  );
}
export const staffControl =
  "w-full min-w-0 max-w-full rounded-lg border bg-card px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary";
export function staffDate(value: Date | string | null | undefined) {
  return value ? new Date(value).toLocaleString() : "Not recorded";
}
export function localDateInput(value: Date | string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
export function safeEvidenceUrl(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
// Never link raw storage keys or construct document tokens on the client.
export function safeAssessmentDownload(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value, window.location.origin);
    if (
      url.origin !== window.location.origin &&
      url.origin !== "https://portal.thejltgroup.co.uk"
    )
      return undefined;
    return url.pathname.startsWith("/api/academy/assessment-document/")
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function StaffLanding() {
  const access = useStaffAuthority();
  return (
    <div className="portal-page portal-v2-page space-y-6">
      <header className="portal-page-header">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[.18em] text-[#25736F]">
            Your assigned responsibilities
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            Staff workspace
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-muted-foreground">
            A focused space for the work you have been assigned. Your personal
            bookings, finance and learning remain in My Agent Portal.
          </p>
        </div>
      </header>
      <div className="portal-v2-workspace grid min-w-0 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <section
          aria-labelledby="assigned-work-heading"
          className="min-w-0 space-y-4"
        >
          <div className="portal-v2-section-head">
            <p className="portal-v2-eyebrow">Start your work</p>
            <h2 id="assigned-work-heading" className="text-xl font-semibold">
              Assigned workspaces
            </h2>
          </div>
          <div className="grid gap-4">
            {access.instructor && (
              <Link
                href="/staff/instructor"
                className="portal-panel grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 rounded-xl border bg-card p-6 text-card-foreground transition-colors hover:border-[#25736F]"
              >
                <BookOpen className="text-[#25736F]" size={24} />
                <h3 className="text-lg font-semibold">Instructor</h3>
                <p className="col-start-2 mt-2 text-sm leading-6 text-muted-foreground">
                  Edit your {access.courseIds.length} explicitly assigned{" "}
                  {access.courseIds.length === 1 ? "course" : "courses"} and
                  review written or document assessments.
                </p>
                <p className="col-start-2 mt-5 text-sm font-semibold text-[#25736F]">
                  Open instructor workspace →
                </p>
              </Link>
            )}
            {access.engagement && (
              <Link
                href="/staff/engagement"
                className="portal-panel grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 rounded-xl border bg-card p-6 text-card-foreground transition-colors hover:border-[#25736F]"
              >
                <ClipboardCheck className="text-[#25736F]" size={24} />
                <h3 className="text-lg font-semibold">Agent Engagement</h3>
                <p className="col-start-2 mt-2 text-sm leading-6 text-muted-foreground">
                  Create and review Academy Actions, follow agent activity and
                  record focused check-ins.
                </p>
                <p className="col-start-2 mt-5 text-sm font-semibold text-[#25736F]">
                  Open engagement workspace →
                </p>
              </Link>
            )}
          </div>
        </section>
        <aside
          aria-label="Staff workspace context"
          className="portal-v2-rail space-y-4"
        >
          <section className="portal-panel rounded-xl border bg-card p-5">
            <h2 className="font-semibold">Leave & availability</h2>
            <Link
              href="/staff/holidays"
              className="mt-3 inline-block text-sm font-semibold text-[#25736F] underline"
            >
              Holidays · request leave and view decisions →
            </Link>
          </section>
          <section className="portal-panel rounded-xl border bg-card p-5">
            <h2 className="mb-3 font-semibold">Restricted responsibilities</h2>
            <p className="text-xs leading-5 text-muted-foreground">
              Permissions are checked again for every server request. This
              workspace does not provide general administration, CRM, finance or
              reporting access.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

export default function StaffWorkspace() {
  const query = useStaffAccess();
  const [location] = useLocation();
  const { access } = query;
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    setDrawerOpen(false);
  }, [location]);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setDrawerOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);
  const hasAccess = access.instructor || access.engagement;
  const deniedRoute =
    (location === "/staff/instructor" && !access.instructor) ||
    ((location === "/staff/engagement" || location === "/staff/calls") &&
      !access.engagement);
  const navigation = (
    <>
      <div className="flex items-center gap-2 font-semibold">
        <ShieldCheck className="text-[#25736F]" size={22} />
        JLT Staff
      </div>
      <p className="mt-2 text-xs text-[#52636D]">
        Assigned work · same agent account
      </p>
      <nav
        aria-label="Staff workspace navigation"
        className="mt-6 flex flex-col items-stretch gap-2"
      >
        <Link
          href="/staff"
          aria-current={location === "/staff" ? "page" : undefined}
          className={`block min-h-11 rounded-lg px-3 py-2.5 text-sm ${location === "/staff" ? "bg-[#B6DDD8] font-semibold text-[#24343D]" : "hover:bg-[#C8E6E2]"}`}
        >
          Workspace home
        </Link>
        {access.instructor && (
          <Link
            href="/staff/instructor"
            aria-current={location === "/staff/instructor" ? "page" : undefined}
            className={`block min-h-11 rounded-lg px-3 py-2.5 text-sm ${location === "/staff/instructor" ? "bg-[#B6DDD8] font-semibold text-[#24343D]" : "hover:bg-[#C8E6E2]"}`}
          >
            Instructor
          </Link>
        )}
        {access.engagement && (
          <Link
            href="/staff/engagement"
            aria-current={location === "/staff/engagement" ? "page" : undefined}
            className={`block min-h-11 rounded-lg px-3 py-2.5 text-sm ${location === "/staff/engagement" ? "bg-[#B6DDD8] font-semibold text-[#24343D]" : "hover:bg-[#C8E6E2]"}`}
          >
            Agent Engagement
          </Link>
        )}
        {access.engagement && (
          <Link
            href="/staff/calls"
            aria-current={location === "/staff/calls" ? "page" : undefined}
            className={`block min-h-11 rounded-lg px-3 py-2.5 text-sm ${location === "/staff/calls" ? "bg-[#B6DDD8] font-semibold text-[#24343D]" : "hover:bg-[#C8E6E2]"}`}
          >
            My Call Diary
          </Link>
        )}
        {hasAccess && (
          <Link
            href="/staff/holidays"
            aria-current={location === "/staff/holidays" ? "page" : undefined}
            className={`block min-h-11 rounded-lg px-3 py-2.5 text-sm ${location === "/staff/holidays" ? "bg-[#B6DDD8] font-semibold text-[#24343D]" : "hover:bg-[#C8E6E2]"}`}
          >
            Holidays
          </Link>
        )}
      </nav>
      <Link
        href="/dashboard"
        className="mt-6 flex items-center gap-2 border-t pt-5 text-sm font-semibold text-[#25736F]"
      >
        <ArrowLeft size={16} />
        My Agent Portal
      </Link>
    </>
  );
  return (
    <Authority.Provider value={access}>
      <div className="min-h-screen bg-[#F4F7F9] font-[Manrope,Arial,sans-serif] text-[#24343D] lg:grid lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="portal-sidebar portal-sidebar-scroll sticky top-0 hidden h-screen overflow-y-auto border-r border-[#BDDDD8] bg-[#D9EFEC] px-5 py-6 lg:block">
          {navigation}
        </aside>
        <div className="min-w-0">
          <header className="portal-header flex items-center gap-3 border-b border-[#DCE5E8] bg-white px-4 py-3 lg:hidden">
            <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="portal-menu-button min-h-11 min-w-11"
                  aria-label="Open staff menu"
                  aria-expanded={drawerOpen}
                >
                  <Menu size={20} />
                </Button>
              </SheetTrigger>
              <SheetContent
                side="left"
                className="portal-sidebar portal-sidebar-scroll w-[min(18rem,calc(100vw-3rem))] max-w-none overflow-y-auto border-[#BDDDD8] bg-[#D9EFEC] p-5 text-[#24343D]"
              >
                <SheetHeader className="sr-only">
                  <SheetTitle>Staff menu</SheetTitle>
                  <SheetDescription>
                    Assigned staff workspaces and your personal agent portal.
                  </SheetDescription>
                </SheetHeader>
                {navigation}
              </SheetContent>
            </Sheet>
            <div className="min-w-0">
              <p className="font-semibold">JLT Staff</p>
              <p className="text-xs text-[#52636D]">
                Assigned work · same agent account
              </p>
            </div>
          </header>
          <main
            data-portal-route-content
            className="portal-main min-w-0 p-4 sm:p-6 lg:p-8"
          >
            <div className="mx-auto max-w-6xl">
              <Suspense fallback={<p role="status">Loading workspace…</p>}>
                {query.eligible && query.isLoading ? (
                  <StaffNotice title="Checking your staff access…" />
                ) : query.error ? (
                  <StaffNotice
                    title="Staff access could not be checked"
                    retry={() => void query.refetch()}
                  >
                    {query.error.message} Your personal portal is still
                    available.
                  </StaffNotice>
                ) : !hasAccess ? (
                  <StaffNotice title="Staff workspace unavailable">
                    You do not currently have an active staff assignment. Your
                    personal portal is unchanged. Contact a Super Admin if an
                    assignment is expected.
                  </StaffNotice>
                ) : deniedRoute ? (
                  <StaffNotice title="This workspace is not assigned to you">
                    Choose one of your permitted workspaces from the navigation.
                  </StaffNotice>
                ) : (
                  <Switch>
                    <Route path="/staff" component={StaffLanding} />
                    {access.instructor && (
                      <Route path="/staff/instructor" component={Instructor} />
                    )}
                    {access.engagement && (
                      <Route path="/staff/engagement" component={Engagement} />
                    )}
                    {access.engagement && (
                      <Route path="/staff/calls" component={Calls} />
                    )}
                    {hasAccess && (
                      <Route path="/staff/holidays" component={Holidays} />
                    )}
                    <Route component={NotFound} />
                  </Switch>
                )}
              </Suspense>
            </div>
          </main>
        </div>
      </div>
    </Authority.Provider>
  );
}
