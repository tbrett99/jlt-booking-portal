import { Toaster } from "@/components/ui/sonner";
import { lazy, Suspense, useLayoutEffect } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Redirect, Route, Switch, useLocation } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { ViewModeProvider, useViewMode } from "./contexts/ViewModeContext";
import PortalLayout from "./components/PortalLayout";
import { Link } from "wouter";
import PortalSessionGuard from "./components/PortalSessionGuard";
import AdminMfaReminder from "./components/AdminMfaReminder";
import AgentSecurityReminder from "./components/AgentSecurityReminder";
const BusinessStaffWorkspace = lazy(
  () => import("./pages/business/BusinessStaffWorkspace")
);
const AdminBusinessStaff = lazy(
  () => import("./pages/business/AdminBusinessStaff")
);
import BusinessStaffPortalLayout, {
  BusinessStaffPortalProvider,
} from "./pages/business/BusinessStaffPortalLayout";

// Critical path — always bundled
const SecurityPage = lazy(() => import("./pages/SecurityPage"));
import LoginPage from "./pages/LoginPage";
import OAuthLoginPage from "./pages/OAuthLoginPage";
import RegisterPage from "./pages/RegisterPage";
import ChangePasswordPage from "./pages/ChangePasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import UnsubscribePage from "./pages/UnsubscribePage";
import PaymentResult from "./pages/PaymentResult";
import PaymentRedirect from "./pages/PaymentRedirect";
import JoinFlow from "./pages/JoinFlow";
import JoinAccept from "./pages/JoinAccept";
import ApplyPage, { ApplyEmbedPage } from "./pages/recruitment/ApplyPage";
import ApplicationFormPage from "./pages/recruitment/ApplicationFormPage";
import InfoFunnelPage from "./pages/InfoFunnelPage";

// Lazy-loaded pages (split into separate chunks)
const AgentDashboard = lazy(() => import("./pages/agent/AgentDashboard"));
const AgentBookings = lazy(() => import("./pages/agent/AgentBookings"));
const AgentRequestTracker = lazy(
  () => import("./pages/agent/AgentRequestTracker")
);
const RegisterBooking = lazy(() => import("./pages/agent/RegisterBooking"));
const AgentBookingDetail = lazy(
  () => import("./pages/agent/AgentBookingDetail")
);
const AmendmentForm = lazy(() => import("./pages/agent/AmendmentForm"));
const CancellationForm = lazy(() => import("./pages/agent/CancellationForm"));
const RefundForm = lazy(() => import("./pages/agent/RefundForm"));
const AgentCommissions = lazy(() => import("./pages/agent/AgentCommissions"));
const CommissionTimeline = lazy(
  () => import("./pages/agent/CommissionTimeline")
);
const AgentCancelBooking = lazy(
  () => import("./pages/agent/AgentCancelBooking")
);
const AgentRequestAmendment = lazy(
  () => import("./pages/agent/AgentRequestAmendment")
);
const AgentFlightRequests = lazy(
  () => import("./pages/agent/AgentFlightRequests")
);
const AgentNotifications = lazy(
  () => import("./pages/agent/AgentNotifications")
);
const AgentMessages = lazy(() => import("./pages/agent/AgentMessages"));
const OnboardingDashboard = lazy(
  () => import("./pages/agent/OnboardingDashboard")
);
const DdSetup = lazy(() => import("./pages/agent/DdSetup"));
const DdComplete = lazy(() => import("./pages/agent/DdComplete"));
const PackagePricingCalculator = lazy(
  () => import("./pages/agent/PackagePricingCalculator")
);
const MyMarginReport = lazy(() => import("./pages/agent/MyMarginReport"));
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard"));
const AdminKanban = lazy(() => import("./pages/admin/AdminKanban"));
const AdminBookingDetail = lazy(
  () => import("./pages/admin/AdminBookingDetail")
);
const AdminUsers = lazy(() => import("./pages/admin/AdminUsers"));
const AdminAmendments = lazy(() => import("./pages/admin/AdminAmendments"));
const AdminRefunds = lazy(() => import("./pages/admin/AdminRefunds"));
const AdminAmendmentKanban = lazy(
  () => import("./pages/admin/AdminAmendmentKanban")
);
const AdminRefundKanban = lazy(() => import("./pages/admin/AdminRefundKanban"));
const CommissionDue = lazy(() => import("./pages/admin/CommissionDue"));
const AdminReports = lazy(() => import("./pages/admin/AdminReports"));
const ManagementHq = lazy(
  () => import("./pages/admin/ManagementHqPortalFirst")
);
const ManagementHqBackground = lazy(
  () => import("./pages/admin/ManagementHqBackground")
);
const CommissionMarginReport = lazy(
  () => import("./pages/admin/CommissionMarginReport")
);
const NotificationTemplates = lazy(
  () => import("./pages/admin/NotificationTemplates")
);
const AdminFlightsPipeline = lazy(
  () => import("./pages/admin/AdminFlightsPipeline")
);
const AdminCommissions = lazy(() => import("./pages/admin/AdminCommissions"));
const AdminCancellations = lazy(
  () => import("./pages/admin/AdminCancellations")
);
const RemittanceManagement = lazy(
  () => import("./pages/admin/RemittanceManagement")
);
const AdminImport = lazy(() => import("./pages/admin/AdminImport"));
const AdminAgentPerformance = lazy(
  () => import("./pages/admin/AdminAgentPerformance")
);
const AdminMessages = lazy(() => import("./pages/admin/AdminMessages"));
const PtsMissingPaymentDate = lazy(
  () => import("./pages/admin/PtsMissingPaymentDate")
);
const CommissionClaimableMissingPaymentDate = lazy(
  () => import("./pages/admin/CommissionClaimableMissingPaymentDate")
);
const AdminNotifPrefs = lazy(() => import("./pages/admin/AdminNotifPrefs"));
const AdminTasks = lazy(() => import("./pages/admin/AdminTasks"));
const AdminCalendar = lazy(() => import("./pages/admin/AdminCalendar"));
const StaffCalls = lazy(() => import("./pages/staff/StaffCalls"));
const StaffHolidays = lazy(() => import("./pages/staff/StaffHolidays"));
const StaffCallReports = lazy(() => import("./pages/admin/StaffCallReports"));
const AgentCalls = lazy(() => import("./pages/agent/AgentCalls"));
const AdminReimbursements = lazy(
  () => import("./pages/admin/AdminReimbursements")
);
const AdminInboxConfig = lazy(() => import("./pages/admin/AdminInboxConfig"));
const AdminApiKeys = lazy(() => import("./pages/admin/AdminApiKeys"));
const AdminOAuthClients = lazy(() => import("./pages/admin/AdminOAuthClients"));
const AdminInboxAudit = lazy(() => import("./pages/admin/AdminInboxAudit"));
const AgentEmailLog = lazy(() => import("./pages/admin/AgentEmailLog"));
const AbandonedSignups = lazy(() => import("./pages/admin/AbandonedSignups"));
const AdminTermsTracker = lazy(() => import("./pages/admin/AdminTermsTracker"));
const AdminTermsFees = lazy(() => import("./pages/admin/AdminTermsFees"));
const TermsRevisionReview = lazy(
  () => import("./pages/admin/TermsRevisionReview")
);
const CrmPipeline = lazy(() => import("./pages/crm/CrmPipeline"));
const CrmProspects = lazy(() => import("./pages/crm/CrmProspects"));
const ProspectDetail = lazy(() => import("./pages/crm/ProspectDetail"));
const CrmCampaigns = lazy(() => import("./pages/crm/CrmCampaigns"));
const EmailMarketing = lazy(() => import("./pages/crm/EmailMarketing"));
const CrmPaymentConfig = lazy(() => import("./pages/crm/CrmPaymentConfig"));
const EnquiryForm = lazy(() => import("./pages/crm/EnquiryForm"));
const AgentApplicationForm = lazy(
  () => import("./pages/crm/AgentApplicationForm")
);
const SignContract = lazy(() => import("./pages/crm/SignContract"));
const MembershipSelection = lazy(
  () => import("./pages/crm/MembershipSelection")
);
const WonAgentPortal = lazy(() => import("./pages/crm/WonAgentPortal"));
const MembershipSuccess = lazy(() => import("./pages/crm/MembershipSuccess"));
const AgentCrm = lazy(() => import("./pages/crm/AgentCrm"));
const AgentSecurityRollout = lazy(
  () => import("./pages/crm/AgentSecurityRollout")
);
const OrbitAccess = lazy(() => import("./pages/crm/OrbitAccess"));
const ContractEvidenceViewer = lazy(
  () => import("./pages/crm/ContractEvidenceViewer")
);
const JoinSessions = lazy(() => import("./pages/crm/JoinSessions"));
const CrmChangeRequests = lazy(() => import("./pages/crm/CrmChangeRequests"));
const Memberships = lazy(() => import("./pages/crm/Memberships"));
const RecruitmentPipeline = lazy(
  () => import("./pages/crm/RecruitmentPipeline")
);
const WorkflowBuilder = lazy(() => import("./pages/crm/WorkflowBuilder"));
const RecruitmentProspectDetail = lazy(
  () => import("./pages/crm/RecruitmentProspectDetail")
);
const RecruitmentDashboard = lazy(
  () => import("./pages/crm/RecruitmentDashboard")
);
const ProfilePage = lazy(() => import("./pages/ProfilePage"));
const MyProfile = lazy(() => import("./pages/MyProfile"));
const MyAgreements = lazy(() => import("./pages/MyAgreements"));
const MyPublicProfile = lazy(() => import("./pages/agent/MyPublicProfile"));
const MyHolidayShowcases = lazy(
  () => import("./pages/agent/MyHolidayShowcases")
);
const PublicProfiles = lazy(() => import("./pages/crm/PublicProfiles"));
const ConsumerSite = lazy(() => import("./pages/consumer/ConsumerSite"));
const TermsAndPolicies = lazy(() => import("./pages/TermsAndPolicies"));
const SupplierDirectory = lazy(() => import("./pages/SupplierDirectory"));
const AdminSuppliers = lazy(() => import("./pages/admin/AdminSuppliers"));
const Incentives = lazy(() => import("./pages/Incentives"));
const AdminSupplierIncentives = lazy(() => import("./pages/admin/AdminSupplierIncentives"));
const SystemWorkflows = lazy(() => import("./pages/admin/SystemWorkflows"));
const Community = lazy(() => import("./pages/Community"));
const AgentCalendar = lazy(() => import("./pages/AgentCalendar"));
const Roadmap = lazy(() => import("./pages/Roadmap"));
const AdminRoadmap = lazy(() => import("./pages/admin/AdminRoadmap"));
const WeeklyDigestAdmin = lazy(
  () => import("./pages/community/WeeklyDigestAdmin")
);
const CommissionWorkloadForecast = lazy(
  () => import("./pages/admin/CommissionWorkloadForecast")
);
const SuperAdminDashboard = lazy(
  () => import("./pages/admin/SuperAdminDashboard")
);
const Competitions = lazy(() => import("./pages/Competitions"));
const AdminCompetitions = lazy(() => import("./pages/admin/AdminCompetitions"));
const AcademyHome = lazy(() => import("./pages/academy/AcademyHome"));
const AcademyCourse = lazy(() => import("./pages/academy/AcademyCourse"));
const AdminAcademy = lazy(() => import("./pages/admin/AdminAcademy"));
const AdminAcademyProgressInsights = lazy(
  () => import("./pages/admin/AdminAcademyProgressInsights")
);
const AcademyActions = lazy(() => import("./pages/academy/AcademyActions"));
const AdminAcademyActions = lazy(
  () => import("./pages/admin/AdminAcademyActions")
);
const AcademyCampaigns = lazy(() => import("./pages/academy/AcademyCampaigns"));
const AdminAcademyCampaigns = lazy(
  () => import("./pages/admin/AdminAcademyCampaigns")
);
const AdminMomentum = lazy(() => import("./pages/admin/AdminMomentum"));
const AdminAgentEngagement = lazy(
  () => import("./pages/admin/AdminAgentEngagement")
);
const AdminAgentSupport = lazy(() => import("./pages/admin/AdminAgentSupport"));
const KnowledgeBase = lazy(() => import("./pages/library/KnowledgeBase"));
const WebinarLibrary = lazy(() => import("./pages/library/WebinarLibrary"));
const AdminLibrary = lazy(() => import("./pages/admin/AdminLibrary"));
const StaffHandbook = lazy(() => import("./pages/admin/StaffHandbook"));
const StaffWorkspace = lazy(() => import("./pages/staff/StaffWorkspace"));
const AdminStaffAccess = lazy(() => import("./pages/admin/AdminStaffAccess"));
import { useAuth } from "./_core/hooks/useAuth";
import { trpc } from "./lib/trpc";
import { Loader2 } from "lucide-react";
import { readBusinessStaffPermissions } from "@shared/business-staff";

function RouteScrollController() {
  const [location] = useLocation();

  useLayoutEffect(() => {
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => {
      window.history.scrollRestoration = previousRestoration;
    };
  }, []);

  useLayoutEffect(() => {
    const resetAllScrollRoots = () => {
      const roots = [
        document.scrollingElement as HTMLElement | null,
        document.documentElement,
        document.body,
        ...Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-portal-primary-scroll-root], [data-portal-scroll-root], [data-portal-route-content]"
          )
        ),
      ].filter((root): root is HTMLElement => Boolean(root));
      Array.from(new Set(roots)).forEach(root => {
        root.scrollTo?.({ top: 0, left: 0, behavior: "auto" });
        root.scrollTop = 0;
      });
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    };

    resetAllScrollRoots();
    const frames = [
      window.requestAnimationFrame(resetAllScrollRoots),
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(resetAllScrollRoots)
      ),
    ];
    const timers = [80, 250, 600, 1_000].map(delay =>
      window.setTimeout(resetAllScrollRoots, delay)
    );
    const enforceInitialRoutePosition = () => resetAllScrollRoots();
    document.addEventListener("scroll", enforceInitialRoutePosition, true);
    const releaseGuard = window.setTimeout(
      () =>
        document.removeEventListener(
          "scroll",
          enforceInitialRoutePosition,
          true
        ),
      1_100
    );

    return () => {
      frames.forEach(frame => window.cancelAnimationFrame(frame));
      timers.forEach(timer => window.clearTimeout(timer));
      window.clearTimeout(releaseGuard);
      document.removeEventListener("scroll", enforceInitialRoutePosition, true);
    };
  }, [location]);

  return null;
}

// ── Onboarding gate — blocks all agent routes until admin activates portal access ──
function OnboardingGate({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [location, navigate] = useLocation();

  // Only gate pure agent accounts (not admins in agent-view)
  const allowedOnboardingPaths = ["/onboarding", "/dd-setup", "/dd-complete"];
  if (
    user?.role === "agent" &&
    (user as any).portalStatus === "onboarding" &&
    !allowedOnboardingPaths.includes(location)
  ) {
    // Redirect to onboarding — use replace so back-button doesn't loop
    if (typeof window !== "undefined") {
      navigate("/onboarding", { replace: true });
    }
    return null;
  }
  return <>{children}</>;
}

// ── Suspended portal guard ──────────────────────────────────────────────────
function SuspendedGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { data } = trpc.crm.agentCrm.getMyProfile.useQuery(undefined, {
    enabled: !!user && user.role === "agent",
    staleTime: 60_000,
  });
  if (data?.profile?.agentStatus === "suspended") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background p-6">
        <div className="max-w-md w-full text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center mx-auto">
            <svg
              className="w-8 h-8 text-purple-600 dark:text-purple-400"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"
              />
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-foreground">
            Account Suspended
          </h1>
          <p className="text-muted-foreground">
            Your portal access has been temporarily suspended. Please contact
            the JLT Memberships team to resolve this.
          </p>
          <a
            href="mailto:memberships@thejltgroup.co.uk"
            className="inline-flex items-center justify-center px-6 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity"
          >
            Contact Memberships
          </a>
          <p className="text-xs text-muted-foreground">
            memberships@thejltgroup.co.uk
          </p>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}

function StaffBookingWriteNotice() {
  return (
    <section className="rounded-xl border bg-card p-5 space-y-3">
      <h1 className="text-lg font-semibold">
        Booking management is not assigned
      </h1>
      <p className="text-sm text-muted-foreground">
        An active booking-management permission is required to submit requests.
        You can still read assigned bookings and request updates when booking
        visibility is enabled.
      </p>
      <Link
        href="/my-bookings"
        className="text-sm font-semibold text-emerald-700 underline"
      >
        Back to My Bookings
      </Link>
    </section>
  );
}

export function AuthRouter() {
  const { user, loading } = useAuth();
  const { isAgentView } = useViewMode();
  const [location] = useLocation();
  const businessStaff = trpc.businessStaff.mine.useQuery(undefined, {
    enabled: !loading && user?.role === "agent",
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div
            className="w-12 h-12 rounded-full flex items-center justify-center"
            style={{ background: "#70FFE8" }}
          >
            <Loader2 className="animate-spin text-[#414141]" size={24} />
          </div>
          <p className="text-muted-foreground text-sm">Loading JLT Portal...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <Switch>
        <Route path="/" component={LoginPage} />
        <Route path="/login" component={LoginPage} />
        {/* Dedicated OAuth login page — shown when /api/oauth2/authorize redirects unauthenticated users */}
        <Route path="/oauth2/login" component={OAuthLoginPage} />
        <Route path="/reset-password" component={ResetPasswordPage} />
        {/* Public payment pages — no auth required */}
        <Route path="/payment/result" component={PaymentResult} />
        <Route path="/pay/:token" component={PaymentRedirect} />
        {/* Public recruitment pages — MUST be before /apply/:prospectId to avoid route conflict */}
        <Route path="/apply" component={ApplyPage} />
        <Route path="/apply/embed" component={ApplyEmbedPage} />
        <Route path="/apply/form" component={ApplicationFormPage} />
        {/* Public CRM pages — no auth required */}
        <Route path="/enquiry" component={EnquiryForm} />
        <Route path="/info" component={InfoFunnelPage} />
        <Route path="/apply/:prospectId" component={AgentApplicationForm} />
        <Route path="/sign-contract/:token" component={SignContract} />
        <Route path="/membership" component={MembershipSelection} />
        <Route path="/membership/success" component={MembershipSuccess} />
        <Route path="/register" component={RegisterPage} />
        {/* Public join / sign-up flow */}
        <Route path="/join" component={JoinFlow} />
        <Route path="/join/complete" component={JoinFlow} />
        <Route path="/join/accept" component={JoinAccept} />
        {/* Public terms & policies — no auth required */}
        <Route path="/terms" component={TermsAndPolicies} />
        {/* Public unsubscribe page — no auth required */}
        <Route path="/unsubscribe" component={UnsubscribePage} />
        <Route component={LoginPage} />
      </Switch>
    );
  }

  // Force password change before accessing any other page.
  // Skip this check during impersonation — admins should not be forced to change
  // the agent's password just to view their account.
  const isImpersonating = document.cookie
    .split(";")
    .some(c => c.trim().startsWith("is_impersonating="));
  if (user.mustChangePassword && !isImpersonating) {
    return <ChangePasswordPage />;
  }
  // Classification is authoritative and fail-closed. Never render the legacy
  // agent shell while the staff registry is loading or unavailable.
  if (user.role === "agent") {
    if (
      businessStaff.isLoading ||
      (businessStaff.isFetching && businessStaff.data?.managed) ||
      !businessStaff.data ||
      businessStaff.error
    ) {
      return (
        <main className="min-h-screen bg-background p-8 text-foreground">
          <h1 className="text-xl font-semibold">Checking Portal access</h1>
          <p className="mt-2">
            {businessStaff.error
              ? "Access could not be verified. No business or financial data has been loaded."
              : "Please wait while your access is checked."}
          </p>
          {businessStaff.error && (
            <button
              type="button"
              className="mt-4 underline"
              onClick={() => businessStaff.refetch()}
            >
              Try again
            </button>
          )}
        </main>
      );
    }
    if (businessStaff.data.managed) {
      const activeStaff =
        businessStaff.data.active && !!businessStaff.data.membership;
      const staffPermissions = readBusinessStaffPermissions(
        activeStaff ? businessStaff.data.membership?.permissions : null
      );
      const bookingsAvailable = activeStaff && staffPermissions.viewBookings;
      const manageAvailable =
        bookingsAvailable && staffPermissions.manageBookings;
      const resourcesAvailable =
        activeStaff &&
        businessStaff.data.membership?.permissions.resourceAccess === true;
      const academyAvailable =
        activeStaff &&
        businessStaff.data.membership?.permissions.academyAccess === true;
      return (
        <BusinessStaffPortalProvider authority={businessStaff.data}>
          <BusinessStaffPortalLayout>
            <Switch>
              <Route
                path="/business-staff"
                component={BusinessStaffWorkspace}
              />
              <Route path="/dashboard" component={BusinessStaffWorkspace} />
              {bookingsAvailable && (
                <Route
                  path="/business-staff/bookings"
                  component={AgentBookings}
                />
              )}
              {bookingsAvailable && (
                <Route path="/my-bookings" component={AgentBookings} />
              )}
              {bookingsAvailable && (
                <Route path="/my-requests" component={AgentRequestTracker} />
              )}
              {bookingsAvailable && (
                <Route path="/messages" component={AgentMessages} />
              )}
              {/* Write-only pages do not mount for read-only staff. Detail keeps
                  booking, message, document and request-status read flows. */}
              <Route path="/bookings/new">
                {manageAvailable ? (
                  <RegisterBooking />
                ) : (
                  <StaffBookingWriteNotice />
                )}
              </Route>
              <Route path="/request-amendment">
                {manageAvailable ? (
                  <AgentRequestAmendment />
                ) : (
                  <StaffBookingWriteNotice />
                )}
              </Route>
              <Route path="/cancel-booking">
                {manageAvailable ? (
                  <AgentCancelBooking />
                ) : (
                  <StaffBookingWriteNotice />
                )}
              </Route>
              <Route path="/flight-requests">
                {manageAvailable ? (
                  <AgentFlightRequests />
                ) : (
                  <StaffBookingWriteNotice />
                )}
              </Route>
              <Route path="/bookings/:id/amend">
                {params =>
                  manageAvailable ? (
                    <AmendmentForm key={params.id} />
                  ) : (
                    <StaffBookingWriteNotice />
                  )
                }
              </Route>
              <Route path="/bookings/:id/cancel">
                {params =>
                  manageAvailable ? (
                    <CancellationForm key={params.id} />
                  ) : (
                    <StaffBookingWriteNotice />
                  )
                }
              </Route>
              <Route path="/bookings/:id/refund">
                {params =>
                  manageAvailable ? (
                    <RefundForm key={params.id} />
                  ) : (
                    <StaffBookingWriteNotice />
                  )
                }
              </Route>
              {bookingsAvailable && (
                <Route path="/bookings/:id">
                  {params => <AgentBookingDetail key={params.id} />}
                </Route>
              )}
              {resourcesAvailable && (
                <Route path="/suppliers">
                  {() => <SupplierDirectory businessStaffMode />}
                </Route>
              )}
              {resourcesAvailable && (
                <Route path="/incentives" component={Incentives} />
              )}
              {resourcesAvailable && (
                <Route path="/knowledge-base" component={KnowledgeBase} />
              )}
              {resourcesAvailable && (
                <Route path="/webinars" component={WebinarLibrary} />
              )}
              {academyAvailable && (
                <Route path="/academy" component={AcademyHome} />
              )}
              {academyAvailable && (
                <Route path="/academy/course/:enrollmentId">
                  {params => (
                    <AcademyCourse enrollmentId={params.enrollmentId} />
                  )}
                </Route>
              )}
              <Route path="/my-agreements" component={MyAgreements} />
              <Route path="/terms" component={TermsAndPolicies} />
              <Route path="/security" component={SecurityPage} />
              <Route component={BusinessStaffWorkspace} />
            </Switch>
          </BusinessStaffPortalLayout>
        </BusinessStaffPortalProvider>
      );
    }
  }

  // Team members exist as onboarding agents before their contract is signed.
  // Their invite must remain outside the onboarding gate and PortalLayout so a
  // secure /join/accept link can always open the contract after sign-in.
  if (location === "/join/accept") {
    return <JoinAccept />;
  }

  const isAdminUser = user.role === "admin" || user.role === "super_admin";

  if (location === "/security") {
    return (
      <PortalLayout>
        <SecurityPage key={user.id} />
      </PortalLayout>
    );
  }

  if (location === "/my-holiday-showcases") {
    const content = (
      <PortalLayout>
        <MyHolidayShowcases />
      </PortalLayout>
    );
    return user.role === "agent" ? (
      <SuspendedGuard>
        <OnboardingGate>{content}</OnboardingGate>
      </SuspendedGuard>
    ) : (
      content
    );
  }

  // Pure agent — always agent routes
  if (user.role === "agent") {
    // Staff uses the same identity but never mounts the personal/global portal
    // shell or an admin view. The capability lookup also enforces active status.
    if (location === "/staff" || location.startsWith("/staff/")) {
      return <StaffWorkspace />;
    }
    return (
      <SuspendedGuard>
        <PortalLayout>
          <OnboardingGate>
            <Switch>
              {/* Public join flow — accessible even when logged in */}
              <Route path="/join" component={JoinFlow} />
              <Route path="/join/complete" component={JoinFlow} />
              <Route path="/join/accept" component={JoinAccept} />
              <Route path="/onboarding" component={OnboardingDashboard} />
              <Route path="/dd-setup" component={DdSetup} />
              <Route path="/dd-complete" component={DdComplete} />
              <Route path="/" component={AgentDashboard} />
              <Route path="/dashboard" component={AgentDashboard} />
              <Route path="/my-bookings" component={AgentBookings} />
              <Route path="/my-requests" component={AgentRequestTracker} />
              <Route path="/bookings/new" component={RegisterBooking} />
              <Route path="/bookings/:id">
                {params => <AgentBookingDetail key={params.id} />}
              </Route>
              <Route path="/bookings/:id/amend">
                {params => <AmendmentForm key={params.id} />}
              </Route>
              <Route path="/bookings/:id/cancel">
                {params => <CancellationForm key={params.id} />}
              </Route>
              <Route path="/bookings/:id/refund">
                {params => <RefundForm key={params.id} />}
              </Route>
              <Route path="/commissions" component={AgentCommissions} />
              <Route path="/my-files-in-minus">
                <Redirect to="/commissions?tab=top-up" replace />
              </Route>
              <Route
                path="/commission-timeline"
                component={CommissionTimeline}
              />
              <Route path="/cancel-booking" component={AgentCancelBooking} />
              <Route
                path="/request-amendment"
                component={AgentRequestAmendment}
              />
              <Route path="/flight-requests" component={AgentFlightRequests} />
              <Route path="/notifications" component={AgentNotifications} />
              <Route path="/messages" component={AgentMessages} />
              <Route path="/my-calls" component={AgentCalls} />
              <Route path="/my-profile" component={MyProfile} />
              <Route path="/my-agreements" component={MyAgreements} />
              <Route path="/my-public-profile" component={MyPublicProfile} />
              <Route path="/profile" component={ProfilePage} />
              <Route path="/unsubscribe" component={UnsubscribePage} />
              <Route path="/suppliers">{() => <SupplierDirectory />}</Route>
              <Route path="/incentives" component={Incentives} />
              <Route
                path="/pricing-calculator"
                component={PackagePricingCalculator}
              />
              <Route path="/my-margin" component={MyMarginReport} />
              <Route path="/community" component={Community} />
              <Route path="/events" component={AgentCalendar} />
              <Route path="/roadmap" component={Roadmap} />
              <Route path="/competitions" component={Competitions} />
              <Route path="/academy" component={AcademyHome} />
              <Route path="/academy/actions" component={AcademyActions} />
              <Route path="/academy/campaigns" component={AcademyCampaigns} />
              <Route path="/knowledge-base" component={KnowledgeBase} />
              <Route path="/webinars" component={WebinarLibrary} />
              <Route path="/academy/preview/course/:courseId">
                {params => <AcademyCourse previewCourseId={params.courseId} />}
              </Route>
              <Route path="/academy/course/:enrollmentId">
                {params => <AcademyCourse enrollmentId={params.enrollmentId} />}
              </Route>
              {/* Terms & Policies — accessible to logged-in agents */}
              <Route path="/terms" component={TermsAndPolicies} />
              {/* Public recruitment pages — accessible even when logged in */}
              <Route path="/apply" component={ApplyPage} />
              <Route path="/apply/embed" component={ApplyEmbedPage} />
              <Route path="/apply/form" component={ApplicationFormPage} />
              <Route
                path="/apply/:prospectId"
                component={AgentApplicationForm}
              />
              {/* Public funnel page — accessible even when logged in */}
              <Route path="/info" component={InfoFunnelPage} />
              {/* OAuth login page — auto-redirects logged-in users back to authorize */}
              <Route path="/oauth2/login" component={OAuthLoginPage} />
              <Route component={NotFound} />
            </Switch>
          </OnboardingGate>
        </PortalLayout>
      </SuspendedGuard>
    );
  }

  // Admin / Super Admin — switch between admin view and agent view
  if (isAdminUser && isAgentView) {
    return (
      <PortalLayout>
        <Switch>
          {/* Public join flow */}
          <Route path="/join" component={JoinFlow} />
          <Route path="/join/complete" component={JoinFlow} />
          <Route path="/join/accept" component={JoinAccept} />
          <Route path="/" component={AgentDashboard} />
          <Route path="/dashboard" component={AgentDashboard} />
          <Route path="/my-bookings" component={AgentBookings} />
          <Route path="/my-requests" component={AgentRequestTracker} />
          <Route path="/bookings/new" component={RegisterBooking} />
          {/* Agent booking detail — but admin still sees admin detail for pipeline management */}
          <Route path="/bookings/:id">
            {params => <AgentBookingDetail key={params.id} />}
          </Route>
          <Route path="/bookings/:id/amend">
            {params => <AmendmentForm key={params.id} />}
          </Route>
          <Route path="/bookings/:id/cancel">
            {params => <CancellationForm key={params.id} />}
          </Route>
          <Route path="/bookings/:id/refund">
            {params => <RefundForm key={params.id} />}
          </Route>
          <Route path="/commissions" component={AgentCommissions} />
          <Route path="/my-files-in-minus">
            <Redirect to="/commissions?tab=top-up" replace />
          </Route>
          <Route path="/commission-timeline" component={CommissionTimeline} />
          <Route path="/cancel-booking" component={AgentCancelBooking} />
          <Route path="/request-amendment" component={AgentRequestAmendment} />
          <Route path="/flight-requests" component={AgentFlightRequests} />
          <Route path="/notifications" component={AgentNotifications} />
          <Route path="/messages" component={AgentMessages} />
          <Route path="/my-calls" component={AgentCalls} />
          <Route path="/my-profile" component={MyProfile} />
          <Route path="/my-agreements" component={MyAgreements} />
          <Route path="/my-public-profile" component={MyPublicProfile} />
          <Route path="/profile" component={ProfilePage} />
          <Route path="/unsubscribe" component={UnsubscribePage} />
          <Route path="/suppliers">{() => <SupplierDirectory />}</Route>
          <Route path="/incentives" component={Incentives} />
          <Route
            path="/pricing-calculator"
            component={PackagePricingCalculator}
          />
          <Route path="/my-margin" component={MyMarginReport} />
          <Route path="/community" component={Community} />
          <Route path="/events" component={AgentCalendar} />
          <Route path="/roadmap" component={Roadmap} />
          <Route path="/competitions" component={Competitions} />
          <Route path="/academy" component={AcademyHome} />
          <Route path="/academy/actions" component={AcademyActions} />
          <Route path="/academy/campaigns" component={AcademyCampaigns} />
          <Route path="/knowledge-base" component={KnowledgeBase} />
          <Route path="/webinars" component={WebinarLibrary} />
          <Route path="/academy/preview/course/:courseId">
            {params => <AcademyCourse previewCourseId={params.courseId} />}
          </Route>
          <Route path="/academy/course/:enrollmentId">
            {params => <AcademyCourse enrollmentId={params.enrollmentId} />}
          </Route>
          {/* Terms & Policies — accessible to admins in agent view */}
          <Route path="/terms" component={TermsAndPolicies} />
          {/* Public recruitment pages — accessible even when logged in */}
          <Route path="/apply" component={ApplyPage} />
          <Route path="/apply/embed" component={ApplyEmbedPage} />
          <Route path="/apply/form" component={ApplicationFormPage} />
          <Route path="/apply/:prospectId" component={AgentApplicationForm} />
          {/* Public funnel page — accessible even when logged in */}
          <Route path="/info" component={InfoFunnelPage} />
          {/* OAuth login page — auto-redirects logged-in users back to authorize */}
          <Route path="/oauth2/login" component={OAuthLoginPage} />
          <Route component={NotFound} />
        </Switch>
      </PortalLayout>
    );
  }
  // Admin / Super Admin — default admin view
  return (
    <PortalLayout>
      <Switch>
        {/* Public join flow */}
        <Route path="/join" component={JoinFlow} />
        <Route path="/join/complete" component={JoinFlow} />
        <Route path="/join/accept" component={JoinAccept} />
        <Route path="/" component={AdminDashboard} />
        <Route path="/dashboard" component={AdminDashboard} />
        <Route path="/pipeline" component={AdminKanban} />
        <Route path="/bookings/:id">
          {params => <AdminBookingDetail key={params.id} />}
        </Route>
        <Route path="/users" component={AdminUsers} />
        <Route path="/amendments" component={AdminAmendments} />
        <Route path="/amendments/pipeline" component={AdminAmendmentKanban} />
        <Route path="/refunds" component={AdminRefunds} />
        <Route path="/refunds/pipeline" component={AdminRefundKanban} />
        <Route path="/commission-due" component={CommissionDue} />
        <Route
          path="/commission-forecast"
          component={CommissionWorkloadForecast}
        />
        <Route path="/commissions-admin" component={AdminCommissions} />
        <Route path="/remittance" component={RemittanceManagement} />
        <Route path="/flights" component={AdminFlightsPipeline} />
        <Route path="/cancellations" component={AdminCancellations} />
        <Route path="/super-admin" component={SuperAdminDashboard} />
        <Route path="/admin/business-staff" component={AdminBusinessStaff} />
        {user.role === "super_admin" && (
          <Route path="/admin/staff-access" component={AdminStaffAccess} />
        )}
        {user.role === "super_admin" && (
          <Route
            path="/admin/management-hq/background"
            component={ManagementHqBackground}
          />
        )}
        {user.role === "super_admin" && (
          <Route path="/admin/management-hq" component={ManagementHq} />
        )}
        <Route path="/reports" component={AdminReports} />
        <Route path="/commission-margin" component={CommissionMarginReport} />
        <Route path="/agent-performance" component={AdminAgentPerformance} />
        <Route
          path="/notification-templates"
          component={NotificationTemplates}
        />
        <Route path="/import" component={AdminImport} />
        <Route path="/pts-missing-payment" component={PtsMissingPaymentDate} />
        <Route
          path="/commission-claimable-missing-payment"
          component={CommissionClaimableMissingPaymentDate}
        />
        <Route path="/messages" component={AdminMessages} />
        <Route path="/notif-prefs" component={AdminNotifPrefs} />
        <Route path="/admin/tasks" component={AdminTasks} />
        <Route path="/admin/calendar" component={AdminCalendar} />
        <Route path="/admin/staff-holidays" component={StaffHolidays} />
        <Route path="/admin/staff-calls" component={StaffCalls} />
        <Route path="/admin/staff-call-reports" component={StaffCallReports} />
        <Route path="/admin/reimbursements" component={AdminReimbursements} />
        <Route path="/admin/inbox-config" component={AdminInboxConfig} />
        <Route path="/admin/inbox-audit" component={AdminInboxAudit} />
        <Route path="/admin/agent-email-log" component={AgentEmailLog} />
        <Route path="/admin/api-keys" component={AdminApiKeys} />
        <Route path="/admin/oauth-clients" component={AdminOAuthClients} />
        {isAdminUser && (
          <Route path="/admin/terms-fees" component={AdminTermsFees} />
        )}
        <Route path="/admin/terms-tracker" component={AdminTermsTracker} />
        {isAdminUser && (
          <Route path="/admin/terms-review" component={TermsRevisionReview} />
        )}
        {/* CRM Routes */}
        <Route path="/crm/pipeline" component={CrmPipeline} />
        <Route path="/crm/prospects" component={CrmProspects} />
        <Route path="/crm/prospects/:id" component={ProspectDetail} />
        <Route path="/crm/campaigns" component={CrmCampaigns} />
        <Route path="/crm/email-marketing" component={EmailMarketing} />
        <Route path="/crm/payment-config" component={CrmPaymentConfig} />
        <Route
          path="/crm/agents/security-rollout"
          component={AgentSecurityRollout}
        />
        <Route path="/crm/agents" component={AgentCrm} />
        <Route
          path="/crm/agents/:userId/contract-evidence"
          component={ContractEvidenceViewer}
        />
        <Route path="/crm/orbit-access" component={OrbitAccess} />
        <Route path="/crm/join-sessions" component={JoinSessions} />
        <Route path="/crm/abandoned-signups" component={AbandonedSignups} />
        <Route path="/crm/change-requests" component={CrmChangeRequests} />
        <Route path="/crm/public-profiles" component={PublicProfiles} />
        <Route path="/crm/memberships" component={Memberships} />
        {/* Recruitment Pipeline */}
        <Route
          path="/crm/recruitment/dashboard"
          component={RecruitmentDashboard}
        />
        <Route path="/crm/recruitment" component={RecruitmentPipeline} />
        <Route
          path="/crm/recruitment/:id"
          component={RecruitmentProspectDetail}
        />
        <Route path="/crm/workflows" component={WorkflowBuilder} />
        {/* Supplier Directory */}
        <Route path="/suppliers">{() => <SupplierDirectory />}</Route>
        <Route path="/admin/suppliers" component={AdminSuppliers} />
        <Route path="/incentives" component={Incentives} />
        <Route path="/admin/supplier-incentives" component={AdminSupplierIncentives} />
        <Route path="/admin/system-workflows" component={SystemWorkflows} />
        <Route path="/community" component={Community} />
        <Route path="/admin/weekly-digest" component={WeeklyDigestAdmin} />
        <Route path="/admin/momentum" component={AdminMomentum} />
        <Route path="/admin/roadmap" component={AdminRoadmap} />
        <Route path="/roadmap" component={Roadmap} />
        <Route path="/competitions" component={Competitions} />
        <Route path="/admin/competitions" component={AdminCompetitions} />
        <Route path="/admin/academy" component={AdminAcademy} />
        <Route
          path="/admin/academy/insights"
          component={AdminAcademyProgressInsights}
        />
        <Route path="/admin/academy/actions" component={AdminAcademyActions} />
        <Route
          path="/admin/academy/campaigns"
          component={AdminAcademyCampaigns}
        />
        <Route path="/admin/library" component={AdminLibrary} />
        <Route path="/admin/staff-handbook" component={StaffHandbook} />
        <Route path="/admin/ai-support" component={AdminAgentSupport} />
        <Route
          path="/admin/agent-engagement"
          component={AdminAgentEngagement}
        />
        <Route path="/knowledge-base" component={KnowledgeBase} />
        <Route path="/webinars" component={WebinarLibrary} />
        <Route path="/profile" component={ProfilePage} />
        <Route path="/my-profile" component={MyProfile} />
        <Route path="/my-agreements" component={MyAgreements} />
        <Route path="/my-public-profile" component={MyPublicProfile} />
        <Route path="/unsubscribe" component={UnsubscribePage} />
        {/* Terms & Policies — accessible to logged-in admins */}
        <Route path="/terms" component={TermsAndPolicies} />
        {/* Public recruitment pages — accessible even when logged in */}
        <Route path="/apply" component={ApplyPage} />
        <Route path="/apply/embed" component={ApplyEmbedPage} />
        <Route path="/apply/form" component={ApplicationFormPage} />
        <Route path="/apply/:prospectId" component={AgentApplicationForm} />
        {/* Public funnel page — accessible even when logged in */}
        <Route path="/info" component={InfoFunnelPage} />
        {/* OAuth login page — auto-redirects logged-in users back to authorize */}
        <Route path="/oauth2/login" component={OAuthLoginPage} />
        <Route component={NotFound} />
      </Switch>
    </PortalLayout>
  );
}

function App() {
  const hostname =
    typeof window === "undefined" ? "" : window.location.hostname.toLowerCase();
  const isConsumerSite =
    hostname === "www.thejltgroup.co.uk" ||
    hostname === "thejltgroup.co.uk" ||
    (typeof window !== "undefined" &&
      window.location.pathname.startsWith("/consumer"));
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute("data-jlt-portal");
    if (isConsumerSite) root.removeAttribute("data-jlt-portal");
    else root.setAttribute("data-jlt-portal", "pale-teal");
    return () => {
      if (previous === null) root.removeAttribute("data-jlt-portal");
      else root.setAttribute("data-jlt-portal", previous);
    };
  }, [isConsumerSite]);
  if (!isConsumerSite && typeof document !== "undefined") {
    document.title = "JLT Group Booking Portal";
    let robots = document.querySelector(
      'meta[name="robots"]'
    ) as HTMLMetaElement | null;
    if (!robots) {
      robots = document.createElement("meta");
      robots.name = "robots";
      document.head.appendChild(robots);
    }
    robots.content = "noindex,nofollow";
  }
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <ViewModeProvider>
          <TooltipProvider>
            <RouteScrollController />
            <Toaster />
            <Suspense
              fallback={
                <div className="min-h-screen flex items-center justify-center bg-background">
                  <div className="flex flex-col items-center gap-3">
                    <div
                      className="w-12 h-12 rounded-full flex items-center justify-center"
                      style={{ background: "#70FFE8" }}
                    >
                      <svg
                        className="animate-spin text-[#414141] w-6 h-6"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                    </div>
                    <p className="text-muted-foreground text-sm">Loading...</p>
                  </div>
                </div>
              }
            >
              {isConsumerSite ? (
                <ConsumerSite />
              ) : (
                <PortalSessionGuard>
                  <AdminMfaReminder />
                  <AgentSecurityReminder />
                  <AuthRouter />
                </PortalSessionGuard>
              )}
            </Suspense>
          </TooltipProvider>
        </ViewModeProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
