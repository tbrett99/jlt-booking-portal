import { useAuth } from "@/_core/hooks/useAuth";
import GlobalSearch from "@/components/GlobalSearch";
import { TermsSigningBanner } from "@/components/TermsSigningBanner";
import { ReadOnlyAccountBanner } from "@/components/ReadOnlyAccountBanner";
import { useStaffAccess } from "@/pages/staff/StaffWorkspace";
import {
  BusinessStaffPortalLayout,
  useBusinessStaffPortalAuthority,
} from "@/pages/business/BusinessStaffPortalLayout";
import { trpc } from "@/lib/trpc";
import { useViewMode } from "@/contexts/ViewModeContext";
import { AgentMomentumIndicator } from "@/components/portal-redesign/AgentMomentumIndicator";
import { usePortalNavigationDrawer } from "@/components/portal-redesign/usePortalNavigationDrawer";
import {
  Bell,
  BookOpen,
  Building2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FileText,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  Users,
  X,
  ArrowLeftRight,
  Clock,
  AlertCircle,
  XCircle,
  PenLine,
  Banknote,
  Upload,
  UserCircle,
  MessageSquare,
  BarChart2,
  CheckSquare,
  BellRing,
  PoundSterling,
  ClipboardList,
  Bot,
  RefreshCw,
  Sparkles,
  FileUp,
  Mail,
  Settings,
  UserSearch,
  Megaphone,
  UserCheck,
  CreditCard,
  FileSpreadsheet,
  Plane,
  UserX,
  UserPlus,
  Key,
  Shield,
  ExternalLink,
  FileSignature,
  Calculator,
  TrendingUp,
  Zap,
  Newspaper,
  Activity,
  Rocket,
  Trophy,
  Globe2,
  GraduationCap,
  ClipboardCheck,
  PlayCircle,
  Gift,
} from "lucide-react";
import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { Link, useLocation } from "wouter";
import { formatDistanceToNow } from "date-fns";

// ─── Orbit Countdown Banner ───────────────────────────────────────────────────
const ORBIT_DEADLINE = new Date("2026-08-01T00:00:00");
const BANNER_DISMISSED_KEY = "orbit-banner-dismissed-v2";

function getTimeLeft() {
  const now = new Date();
  const diff = ORBIT_DEADLINE.getTime() - now.getTime();
  if (diff <= 0) return null;
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  return { days, hours, mins };
}

function OrbitCountdownBanner() {
  const [dismissed, setDismissed] = useState(() => {
    // Use sessionStorage so the banner reappears every time the user logs in (new session)
    try {
      return sessionStorage.getItem(BANNER_DISMISSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [timeLeft, setTimeLeft] = useState(() => getTimeLeft());
  useEffect(() => {
    const id = setInterval(() => setTimeLeft(getTimeLeft()), 60000);
    return () => clearInterval(id);
  }, []);
  const dismiss = () => {
    try {
      sessionStorage.setItem(BANNER_DISMISSED_KEY, "1");
    } catch {}
    setDismissed(true);
  };
  if (dismissed || !timeLeft) return null;
  const urgency =
    timeLeft.days <= 7
      ? "bg-red-600"
      : timeLeft.days <= 14
        ? "bg-amber-500"
        : "bg-[#02E6D2]";
  const textColor = timeLeft.days <= 14 ? "text-white" : "text-gray-900";
  return (
    <div
      className={`${urgency} ${textColor} px-4 py-2.5 flex items-start justify-between gap-4 text-sm font-medium`}
    >
      <div className="flex items-start gap-2 flex-1">
        <Rocket size={15} className="shrink-0 mt-0.5" />
        <span>
          <strong>Orbit Switch-Over:</strong> All new bookings must be made in
          Orbit from <strong>1st August 2026</strong>. If you already have an
          Orbit login, please use it for all new bookings now. If you don't have
          access yet, contact support immediately to arrange your login.
        </span>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className="flex items-center gap-1.5 font-mono text-xs bg-black/10 rounded px-2 py-1 whitespace-nowrap">
          <span>
            <strong>{timeLeft.days}</strong>d
          </span>
          <span>
            <strong>{timeLeft.hours}</strong>h
          </span>
          <span>
            <strong>{timeLeft.mins}</strong>m
          </span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="opacity-70 hover:opacity-100 transition-opacity"
          aria-label="Dismiss"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}

// ─── Types ────────────────────────────────────────────────────────────────────
interface NavItem {
  label: string;
  href: string;
  icon: React.ReactNode;
  badge?: number;
  external?: boolean;
  exact?: boolean;
}

export interface NavGroup {
  label: string;
  icon: React.ReactNode;
  items: NavItem[];
  defaultOpen?: boolean;
  // Daily-use links are intentionally always visible without adding another heading.
  pinned?: boolean;
  // If set, the group header itself is a link
  href?: string;
}

// ─── Sidebar nav group component ─────────────────────────────────────────────
// ─── Open CRM Button (magic link SSO) ───────────────────────────────────────
function OpenCrmButton({ collapsed }: { collapsed: boolean }) {
  const generateToken = trpc.sso.generateToken.useMutation();

  const handleClick = useCallback(async () => {
    try {
      const { ssoUrl } = await generateToken.mutateAsync();
      window.open(ssoUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      console.error("SSO token generation failed", err);
      alert("Could not open Orbit. Please try again.");
    }
  }, [generateToken]);

  return (
    <div className="px-2 pb-1 border-t border-sidebar-border pt-2">
      <button
        onClick={handleClick}
        disabled={generateToken.isPending}
        title="Open Orbit"
        aria-label="Open Orbit"
        className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-60 ${collapsed ? "justify-center" : ""}`}
        style={{ color: "var(--primary)", background: "var(--secondary)" }}
      >
        {generateToken.isPending ? (
          <RefreshCw size={16} className="animate-spin" />
        ) : (
          <ExternalLink size={16} />
        )}
        {!collapsed && (
          <span>{generateToken.isPending ? "Opening..." : "Open Orbit"}</span>
        )}
      </button>
    </div>
  );
}

export function SidebarGroup({
  group,
  location,
  collapsed,
  onNavigate,
  unreadMessageCount,
  overdueCount,
  preferenceScope,
}: {
  group: NavGroup;
  location: string;
  collapsed: boolean;
  onNavigate: () => void;
  unreadMessageCount?: number;
  overdueCount?: number;
  preferenceScope: string;
}) {
  const matchesItem = (item: NavItem) =>
    !item.external &&
    (location === item.href ||
      (!item.exact && item.href !== "/" && location.startsWith(item.href)));
  const isAnyActive = group.items.some(item => matchesItem(item));
  const groupPreferenceKey = `${preferenceScope}:${group.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const [open, setOpen] = useState(() => {
    if (group.pinned || isAnyActive) return true;
    try {
      const saved = window.localStorage.getItem(groupPreferenceKey);
      if (saved === "open") return true;
      if (saved === "closed") return false;
    } catch {
      // Navigation remains fully usable when browser storage is unavailable.
    }
    return group.defaultOpen ?? false;
  });

  // A page reached through search, a notification, or a direct link should never
  // appear hidden inside a collapsed section.
  useEffect(() => {
    if (!group.pinned && isAnyActive) {
      setOpen(true);
    }
  }, [group.pinned, isAnyActive]);

  const toggleGroup = () => {
    setOpen(wasOpen => {
      const nextOpen = !wasOpen;
      try {
        window.localStorage.setItem(
          groupPreferenceKey,
          nextOpen ? "open" : "closed"
        );
      } catch {
        // The in-memory state still provides the expected behaviour.
      }
      return nextOpen;
    });
  };

  const getItemBadge = (item: NavItem) => {
    if (item.href === "/messages" && (unreadMessageCount ?? 0) > 0)
      return unreadMessageCount ?? 0;
    if (item.href === "/admin/tasks" && (overdueCount ?? 0) > 0)
      return overdueCount ?? 0;
    return item.badge ?? 0;
  };

  if (collapsed) {
    // In collapsed mode show only icons for active items
    return (
      <>
        {group.items.map(item => {
          const isActive = matchesItem(item);
          const badge = getItemBadge(item);
          const itemClass = `flex items-center justify-center w-10 h-10 mx-auto rounded-lg transition-colors relative ${
            isActive
              ? "bg-sidebar-primary text-sidebar-primary-foreground"
              : "text-sidebar-foreground hover:bg-sidebar-accent opacity-70 hover:opacity-100"
          }`;
          const itemContent = (
            <span className="relative">
              {item.icon}
              {(badge ?? 0) > 0 && (
                <span
                  className="absolute -top-1.5 -right-1.5 min-w-[14px] h-3.5 px-0.5 rounded-full text-[9px] font-bold flex items-center justify-center"
                  style={{ background: "#ef4444", color: "white" }}
                >
                  {(badge ?? 0) > 9 ? "9+" : badge}
                </span>
              )}
            </span>
          );
          if (item.external)
            return (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className={itemClass}
                onClick={onNavigate}
                title={item.label}
                aria-label={item.label}
              >
                {itemContent}
              </a>
            );
          return (
            <Link
              key={item.href}
              href={item.href}
              className={itemClass}
              onClick={onNavigate}
              title={item.label}
              aria-label={item.label}
              aria-current={isActive ? "page" : undefined}
            >
              {itemContent}
            </Link>
          );
        })}
      </>
    );
  }

  return (
    <div
      className={`space-y-1 ${group.pinned ? "pb-2 border-b border-sidebar-border/70" : "pt-1.5"}`}
    >
      {/* Group header */}
      {!group.pinned && (
        <button
          onClick={toggleGroup}
          aria-expanded={open}
          data-open={open || isAnyActive}
          className="portal-nav-group group flex items-center gap-2.5 w-full rounded-lg border px-2.5 py-2 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <span className="portal-nav-group-icon flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md">
            {group.icon}
          </span>
          <span className="flex-1 text-left text-[11px] font-extrabold uppercase tracking-[0.12em] leading-tight">
            {group.label}
          </span>
          {group.label === "Communication" && (unreadMessageCount ?? 0) > 0 && (
            <span
              className="min-w-[18px] h-4.5 px-1 rounded-full text-[10px] font-bold flex items-center justify-center"
              style={{ background: "#ef4444", color: "white" }}
            >
              {(unreadMessageCount ?? 0) > 99 ? "99+" : unreadMessageCount}
            </span>
          )}
          <ChevronDown
            size={14}
            className={`portal-nav-chevron flex-shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        </button>
      )}
      {(group.pinned || open) && (
        <div className="space-y-0.5 pl-1">
          {group.items.map(item => {
            const isActive = matchesItem(item);
            const badge = getItemBadge(item);
            const itemClass = `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors ${
              isActive
                ? "bg-sidebar-primary text-sidebar-primary-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground opacity-80 hover:opacity-100"
            }`;
            const itemContent = (
              <>
                <span className="relative flex-shrink-0">
                  {item.icon}
                  {(badge ?? 0) > 0 && (
                    <span
                      className="absolute -top-1.5 -right-1.5 min-w-[14px] h-3.5 px-0.5 rounded-full text-[9px] font-bold flex items-center justify-center"
                      style={{ background: "#ef4444", color: "white" }}
                    >
                      {(badge ?? 0) > 9 ? "9+" : badge}
                    </span>
                  )}
                </span>
                <span className="flex-1 truncate">{item.label}</span>
                {(badge ?? 0) > 0 && (
                  <span
                    className="ml-auto min-w-[20px] h-5 px-1 rounded-full text-xs font-bold flex items-center justify-center"
                    style={{ background: "#ef4444", color: "white" }}
                  >
                    {(badge ?? 0) > 99 ? "99+" : badge}
                  </span>
                )}
              </>
            );
            return item.external ? (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className={itemClass}
                onClick={onNavigate}
              >
                {itemContent}
              </a>
            ) : (
              <Link
                key={item.href}
                href={item.href}
                className={itemClass}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
              >
                {itemContent}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Main layout ──────────────────────────────────────────────────────────────
const PortalFrame = createContext(false);

// Dispatch before mounting the ordinary shell: disabled legacy queries and
// mutation hooks are not a safe substitute for keeping that body unmounted.
// Resource and Academy pages can retain their own nested PortalLayout calls.
export default function PortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const authority = useBusinessStaffPortalAuthority();
  const alreadyFramed = useContext(PortalFrame);
  if (alreadyFramed) return <>{children}</>;
  return (
    <PortalFrame.Provider value={true}>
      {authority !== null ? (
        <BusinessStaffPortalLayout>{children}</BusinessStaffPortalLayout>
      ) : (
        <RegularPortalLayout>{children}</RegularPortalLayout>
      )}
    </PortalFrame.Provider>
  );
}

function RegularPortalLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const readOnly = user?.readOnly === true;
  const [location] = useLocation();
  const { isAgentView, setViewMode } = useViewMode();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Agents arrive on a focused home page. They can expand the full navigation
  // whenever they want it, without the sidebar competing with the content.
  const [desktopCollapsed, setDesktopCollapsed] = useState(
    () => user?.role === "agent"
  );
  const collapsed = desktopCollapsed && !sidebarOpen;
  const [notifOpen, setNotifOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  usePortalNavigationDrawer({
    open: sidebarOpen,
    onClose: closeSidebar,
    sidebarRef,
    contentRef,
    openerRef,
    closeButtonRef,
  });

  const isAdminUser = user?.role === "admin" || user?.role === "super_admin";
  const isAgent = user?.role === "agent";
  const isAgentNavigation = isAgent || isAgentView;
  const { access: staffAccess } = useStaffAccess();

  // Orbit beta access — only fetch for agents (admins always see it)
  // No staleTime so the flag is always fresh on page load/navigation
  const { data: myProfile } = trpc.crm.agentCrm.getMyProfile.useQuery(
    undefined,
    {
      enabled: !!user && isAgent,
    }
  );
  const orbitEnabled = isAdminUser || myProfile?.orbitEnabled === true;

  const { data: unreadCount = 0, refetch: refetchCount } =
    trpc.notifications.unreadCount.useQuery(undefined, {
      refetchInterval: 30000,
      // staleTime matches the poll interval so React Query won't re-render subscribers
      // unless the data actually changes between polls.
      staleTime: 30000,
    });

  const { data: unreadMessageCount = 0 } = trpc.notes.totalUnreadCount.useQuery(
    undefined,
    {
      enabled: isAdminUser && !isAgentView,
      refetchInterval: 30000,
      staleTime: 30000,
    }
  );

  // Agent: count of unanswered threads (latest note from admin)
  const { data: agentUnansweredThreads = [] } =
    trpc.notes.myUnansweredThreads.useQuery(undefined, {
      enabled: !isAdminUser || isAgentView,
      refetchInterval: 60000,
      staleTime: 60000,
    });
  const agentUnansweredCount = agentUnansweredThreads.length;

  const { data: overdueData } = trpc.crm.agentCrm.getOverdueCount.useQuery(
    undefined,
    {
      enabled: isAdminUser && !isAgentView,
      refetchInterval: 120000,
      staleTime: 120000,
    }
  );
  const overdueCount = overdueData?.count ?? 0;

  const { data: notifications, refetch: refetchNotifs } =
    trpc.notifications.myNotifications.useQuery(undefined, {
      enabled: notifOpen,
    });

  const markRead = trpc.notifications.markRead.useMutation({
    onSuccess: () => {
      refetchCount();
      refetchNotifs();
    },
  });

  // ── Urgent counts for top bar (admin only) ─────────────────────────────────
  // Single lightweight SQL query replaces 4 heavy full-table fetches.
  const { data: urgentCounts } = trpc.dashboard.urgentCounts.useQuery(
    undefined,
    {
      enabled: isAdminUser && !isAgentView,
      refetchInterval: 60000,
      staleTime: 60000,
    }
  );

  const filesToAddToPts = urgentCounts?.filesToAddToPts ?? 0;
  const newAmendments = urgentCounts?.newAmendments ?? 0;
  const newRefunds = urgentCounts?.newRefunds ?? 0;
  const commissionDueCount = urgentCounts?.commissionDueCount ?? 0;
  const outstandingReimbs = urgentCounts?.outstandingReimbs ?? 0;
  const lateUnactionedCount = urgentCounts?.lateUnactionedCount ?? 0;
  const pendingFlightCount = urgentCounts?.pendingFlightCount ?? 0;
  const newSignUpsCount = urgentCounts?.newSignUpsCount ?? 0;

  const urgentStats =
    isAdminUser && !isAgentView
      ? [
          {
            label: "To Add to PTS",
            value: filesToAddToPts,
            href: "/pipeline",
            color: "#92400e",
            bg: "#fef3c7",
          },
          {
            label: "New Amendments",
            value: newAmendments,
            href: "/amendments/pipeline",
            color: "#7c3aed",
            bg: "#f5f3ff",
          },
          {
            label: "New Refunds",
            value: newRefunds,
            href: "/refunds/pipeline",
            color: "#9d174d",
            bg: "#fce7f3",
          },
          {
            label: "Outstanding Reimb.",
            value: outstandingReimbs as number,
            href: "/admin/reimbursements",
            color: "#1e3a5f",
            bg: "#dbeafe",
          },
          {
            label: "Commission Due",
            value: commissionDueCount,
            href: "/commission-due",
            color: "#065f46",
            bg: "#d1fae5",
          },
          {
            label: "Late Reimb.",
            value: lateUnactionedCount as number,
            href: "/admin/reimbursements",
            color: "#7c2d12",
            bg: "#fee2e2",
          },
          {
            label: "Pending Flights",
            value: pendingFlightCount as number,
            href: "/flights",
            color: "#1e40af",
            bg: "#dbeafe",
          },
          {
            label: "New Sign-Ups",
            value: newSignUpsCount as number,
            href: "/crm/memberships",
            color: "#5b21b6",
            bg: "#ede9fe",
          },
        ]
      : [];

  // ── Agent nav ─────────────────────────────────────────────────────────────
  const agentNavGroups: NavGroup[] = [
    {
      label: "Support",
      icon: <CalendarDays size={16} />,
      pinned: true,
      items: [
        {
          label: "My Support Calls",
          href: "/my-calls",
          icon: <CalendarDays size={16} />,
        },
      ],
    },
    {
      label: "My Bookings",
      icon: <Home size={16} />,
      defaultOpen: true,
      items: [
        { label: "Home", href: "/dashboard", icon: <Home size={16} /> },
        {
          label: "My Bookings & Requests",
          href: "/my-bookings",
          icon: <BookOpen size={16} />,
        },
        {
          label: "Request Tracker",
          href: "/my-requests",
          icon: <Clock size={16} />,
        },
        {
          label: "Request Amendment",
          href: "/request-amendment",
          icon: <PenLine size={16} />,
        },
        {
          label: "Cancel a Booking",
          href: "/cancel-booking",
          icon: <XCircle size={16} />,
        },
        {
          label: "Flight Requests",
          href: "/flight-requests",
          icon: <Plane size={16} />,
        },
      ],
    },
    {
      label: "Finance",
      icon: <Banknote size={16} />,
      defaultOpen: true,
      items: [
        {
          label: "My Commissions",
          href: "/commissions",
          icon: <Banknote size={16} />,
        },
        {
          label: "Commission Timeline",
          href: "/commission-timeline",
          icon: <CalendarDays size={16} />,
        },
        {
          label: "My Commission Margin",
          href: "/my-margin",
          icon: <TrendingUp size={16} />,
        },
      ],
    },
    {
      label: "Communication",
      icon: <MessageSquare size={16} />,
      defaultOpen: true,
      items: [
        {
          label: "Messages",
          href: "/messages",
          icon: <MessageSquare size={16} />,
        },
      ],
    },
    {
      label: "Learning",
      icon: <GraduationCap size={16} />,
      defaultOpen: true,
      items: [
        {
          label: "JLT Academy",
          href: "/academy",
          icon: <GraduationCap size={16} />,
        },
        {
          label: "My Academy Actions",
          href: "/academy/actions",
          icon: <ClipboardCheck size={16} />,
        },
        ...(isAgent && (staffAccess.instructor || staffAccess.engagement)
          ? [
              {
                label: "Staff workspace",
                href: "/staff",
                icon: <Shield size={16} />,
              },
            ]
          : []),
        {
          label: "Knowledge Base",
          href: "/knowledge-base",
          icon: <BookOpen size={16} />,
        },
        {
          label: "Webinar Library",
          href: "/webinars",
          icon: <PlayCircle size={16} />,
        },
      ],
    },
    {
      label: "Community & Events",
      icon: <Newspaper size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Community Hub",
          href: "/community",
          icon: <Newspaper size={16} />,
        },
        {
          label: "Events Calendar",
          href: "/events",
          icon: <CalendarDays size={16} />,
        },
        {
          label: "Competitions",
          href: "/competitions",
          icon: <Trophy size={16} />,
        },
        {
          label: "Roadmap & Suggestions",
          href: "/roadmap",
          icon: <Rocket size={16} />,
        },
      ],
    },
    {
      label: "Supplier Directory",
      icon: <Building2 size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Supplier Directory",
          href: "/suppliers",
          icon: <Building2 size={16} />,
        },
        {
          label: "Incentives & Agent Rates",
          href: "/incentives",
          icon: <Gift size={16} />,
        },
      ],
    },
    {
      label: "My Account",
      icon: <UserCheck size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "My Profile",
          href: "/my-profile",
          icon: <UserCheck size={16} />,
        },
        {
          label: "My Public Profile",
          href: "/my-public-profile",
          icon: <Globe2 size={16} />,
        },
      ],
    },
    {
      label: "Pricing & Fees",
      icon: <Calculator size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Package Pricing Calculator",
          href: "/pricing-calculator",
          icon: <Calculator size={16} />,
        },
        {
          label: "PTS Fees",
          href: "https://fees.thejltgroup.co.uk",
          icon: <ExternalLink size={16} />,
          external: true,
        },
        {
          label: "Card Fees",
          href: "https://fees.thejltgroup.co.uk/card-fees",
          icon: <CreditCard size={16} />,
          external: true,
        },
      ],
    },
  ];
  // ── Admin nav groups ──────────────────────────────────────────────────────
  const adminNavGroups: NavGroup[] = [
    {
      label: "Daily Work",
      icon: <LayoutDashboard size={16} />,
      defaultOpen: true,
      pinned: true,
      items: [
        {
          label: "Dashboard",
          href: "/dashboard",
          icon: <LayoutDashboard size={16} />,
        },
        {
          label: "Messages",
          href: "/messages",
          icon: <MessageSquare size={16} />,
        },
        {
          label: "Tasks",
          href: "/admin/tasks",
          icon: <CheckSquare size={16} />,
        },
        {
          label: "Calendar",
          href: "/admin/calendar",
          icon: <CalendarDays size={16} />,
        },
        {
          label: "Staff Call Diaries",
          href: "/admin/staff-calls",
          icon: <CalendarDays size={16} />,
        },
      ],
    },
    {
      label: "Operations",
      icon: <ClipboardList size={16} />,
      defaultOpen: true,
      items: [
        {
          label: "Bookings Pipeline",
          href: "/pipeline",
          icon: <ClipboardList size={16} />,
        },
        {
          label: "Amendments Pipeline",
          href: "/amendments/pipeline",
          icon: <FileText size={16} />,
        },
        {
          label: "Refund Pipeline",
          href: "/refunds/pipeline",
          icon: <RefreshCw size={16} />,
        },
        {
          label: "Reimbursements",
          href: "/admin/reimbursements",
          icon: <PoundSterling size={16} />,
        },
        {
          label: "Flight Requests",
          href: "/flights",
          icon: <Plane size={16} />,
        },
        {
          label: "Cancellations",
          href: "/cancellations",
          icon: <XCircle size={16} />,
        },
      ],
    },
    {
      label: "Commissions & Payments",
      icon: <Banknote size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Commission Due",
          href: "/commission-due",
          icon: <AlertCircle size={16} />,
        },
        {
          label: "Commission Forecast",
          href: "/commission-forecast",
          icon: <CalendarDays size={16} />,
        },
        {
          label: "Commission Management",
          href: "/commissions-admin",
          icon: <Sparkles size={16} />,
        },
        {
          label: "PTS Remittance",
          href: "/remittance",
          icon: <FileSpreadsheet size={16} />,
        },
      ],
    },
    {
      label: "Agents & Membership",
      icon: <UserSearch size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Agent CRM",
          href: "/crm/agents",
          icon: <UserCheck size={16} />,
        },
        {
          label: "Memberships",
          href: "/crm/memberships",
          icon: <CreditCard size={16} />,
        },
        {
          label: "Orbit Access",
          href: "/crm/orbit-access",
          icon: <Zap size={16} />,
        },
        {
          label: "Change Requests",
          href: "/crm/change-requests",
          icon: <ClipboardList size={16} />,
        },
        {
          label: "Public Profiles",
          href: "/crm/public-profiles",
          icon: <Globe2 size={16} />,
        },
        {
          label: "Agent Engagement",
          href: "/admin/agent-engagement",
          icon: <Activity size={16} />,
        },
      ],
    },
    {
      label: "Marketing & Recruitment",
      icon: <Megaphone size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Recruitment Dashboard",
          href: "/crm/recruitment/dashboard",
          icon: <Activity size={16} />,
        },
        {
          label: "Agent Recruitment",
          href: "/crm/recruitment",
          icon: <UserPlus size={16} />,
        },
        {
          label: "Sign-Up Applications",
          href: "/crm/join-sessions",
          icon: <UserSearch size={16} />,
        },
        {
          label: "Abandoned Sign-Ups",
          href: "/crm/abandoned-signups",
          icon: <UserX size={16} />,
        },
        {
          label: "Prospects",
          href: "/crm/prospects",
          icon: <Users size={16} />,
        },
        {
          label: "Email Marketing",
          href: "/crm/email-marketing",
          icon: <Megaphone size={16} />,
        },
        {
          label: "Email Workflows",
          href: "/crm/workflows",
          icon: <Mail size={16} />,
        },
      ],
    },
    {
      label: "Staff Handbook",
      icon: <BookOpen size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Staff Handbook",
          href: "/admin/staff-handbook",
          icon: <BookOpen size={16} />,
        },
      ],
    },
    {
      label: "Academy",
      icon: <GraduationCap size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Academy Manager",
          href: "/admin/academy",
          icon: <GraduationCap size={16} />,
          exact: true,
        },
        {
          label: "Academy Progress & Insights",
          href: "/admin/academy/insights",
          icon: <BarChart2 size={16} />,
        },
        {
          label: "Academy Actions",
          href: "/admin/academy/actions",
          icon: <ClipboardCheck size={16} />,
        },
        {
          label: "Knowledge & Webinars",
          href: "/admin/library",
          icon: <BookOpen size={16} />,
        },
        {
          label: "AI Support Pilot",
          href: "/admin/ai-support",
          icon: <Bot size={16} />,
        },
      ],
    },
    {
      label: "Insights",
      icon: <BarChart2 size={16} />,
      defaultOpen: false,
      items: [
        ...(user?.role === "super_admin"
          ? [
              {
                label: "Business Intelligence",
                href: "/super-admin",
                icon: <Activity size={16} />,
              },
              {
                label: "Management HQ · pilot",
                href: "/admin/management-hq",
                icon: <BarChart2 size={16} />,
              },
            ]
          : []),
        {
          label: "Admin Reports",
          href: "/reports",
          icon: <FileText size={16} />,
        },
        {
          label: "Call Reporting",
          href: "/admin/staff-call-reports",
          icon: <BarChart2 size={16} />,
        },
        {
          label: "Commission Margin",
          href: "/commission-margin",
          icon: <TrendingUp size={16} />,
        },
        {
          label: "Agent Performance",
          href: "/agent-performance",
          icon: <BarChart2 size={16} />,
        },
      ],
    },
    {
      label: "Community",
      icon: <Newspaper size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "Community Hub",
          href: "/community",
          icon: <Newspaper size={16} />,
        },
        {
          label: "Weekly Digest",
          href: "/admin/weekly-digest",
          icon: <Mail size={16} />,
        },
        {
          label: "JLT Momentum",
          href: "/admin/momentum",
          icon: <Sparkles size={16} />,
        },
        {
          label: "Competitions",
          href: "/admin/competitions",
          icon: <Trophy size={16} />,
        },
        {
          label: "Roadmap Manager",
          href: "/admin/roadmap",
          icon: <Rocket size={16} />,
        },
      ],
    },
    {
      label: "Supplier Directory",
      icon: <Building2 size={16} />,
      defaultOpen: false,
      items: [
        {
          label: "View Directory",
          href: "/suppliers",
          icon: <Building2 size={16} />,
        },
        {
          label: "Manage Suppliers",
          href: "/admin/suppliers",
          icon: <Building2 size={16} />,
        },
        {
          label: "Incentives & Agent Rates",
          href: "/incentives",
          icon: <Gift size={16} />,
        },
        {
          label: "Manage Offers",
          href: "/admin/supplier-incentives",
          icon: <Gift size={16} />,
        },
      ],
    },
    {
      label: "System Settings",
      icon: <Settings size={16} />,
      defaultOpen: false,
      items: [
        { label: "Users", href: "/users", icon: <Users size={16} /> },
        {
          label: "Business staff",
          href: "/admin/business-staff",
          icon: <UserCheck size={16} />,
        },
        ...(user?.role === "super_admin"
          ? [
              {
                label: "Staff assignments",
                href: "/admin/staff-access",
                icon: <Shield size={16} />,
              },
            ]
          : []),
        { label: "Import CSV", href: "/import", icon: <FileUp size={16} /> },
        {
          label: "Payment Config",
          href: "/crm/payment-config",
          icon: <PoundSterling size={16} />,
        },
        ...(user?.role === "super_admin"
          ? [
              {
                label: "Notification Templates",
                href: "/notification-templates",
                icon: <Bell size={16} />,
              },
            ]
          : []),
        {
          label: "Notif. Preferences",
          href: "/notif-prefs",
          icon: <BellRing size={16} />,
        },
        {
          label: "System Workflows",
          href: "/admin/system-workflows",
          icon: <Zap size={16} />,
        },
        {
          label: "Inbox Config",
          href: "/admin/inbox-config",
          icon: <Settings size={16} />,
        },
        {
          label: "Inbox Search History",
          href: "/admin/inbox-audit",
          icon: <Mail size={16} />,
        },
        {
          label: "Agent Email Log",
          href: "/admin/agent-email-log",
          icon: <Mail size={16} />,
        },
        ...(user?.role === "super_admin" || user?.role === "admin"
          ? [
              {
                label: "API Keys",
                href: "/admin/api-keys",
                icon: <Key size={16} />,
              },
              {
                label: "OAuth Clients",
                href: "/admin/oauth-clients",
                icon: <Shield size={16} />,
              },
              {
                label: "Terms & Fees",
                href: "/admin/terms-fees",
                icon: <FileSignature size={16} />,
              },
              {
                label: "Terms Tracker",
                href: "/admin/terms-tracker",
                icon: <FileSignature size={16} />,
              },
            ]
          : []),
      ],
    },
  ];

  // When an agent is in onboarding state, show only a minimal nav
  const isOnboardingAgent =
    user?.role === "agent" && (user as any).portalStatus === "onboarding";
  const sidebarPreferenceScope = `jlt-sidebar:${user?.id ?? "anonymous"}:${isAgentView ? "agent-view" : (user?.role ?? "unknown")}`;

  const onboardingNavGroups: NavGroup[] = [
    {
      label: "Getting Started",
      icon: <Home size={16} />,
      defaultOpen: true,
      items: [
        {
          label: "Complete Onboarding",
          href: "/onboarding",
          icon: <UserCheck size={16} />,
        },
      ],
    },
  ];

  const navGroups = isOnboardingAgent
    ? onboardingNavGroups
    : user?.role === "agent" || isAgentView
      ? agentNavGroups
      : adminNavGroups;

  // Explicit write-entry shortcuts only, not a permission/security boundary.
  // Mixed read/write pages (finance, CRM, calendar, users, etc.) stay available;
  // legacy page actions are rejected by the server, not intercepted here.
  const visibleNavGroups = readOnly
    ? navGroups.map(group => ({
        ...group,
        items: group.items.filter(
          item =>
            ![
              "/import",
              "/bookings/new",
              "/request-amendment",
              "/cancel-booking",
            ].includes(item.href)
        ),
      }))
    : navGroups;

  const handleBellClick = () => {
    setNotifOpen(prev => !prev);
    if (!readOnly && !notifOpen && unreadCount > 0) {
      markRead.mutate();
    }
  };

  const [, navigate] = useLocation();
  const handleSwitchView = () => {
    const next = isAgentView ? "admin" : "agent";
    setViewMode(next);
    navigate("/dashboard");
  };

  const roleBadgeStyle = (role?: string) => {
    if (role === "super_admin")
      return {
        background: "var(--sidebar-primary)",
        color: "var(--foreground)",
      };
    if (role === "admin") return { background: "#FFC3BC", color: "#414141" };
    return { background: "#FFF6ED", color: "#414141" };
  };

  const roleLabel = (role?: string) => {
    if (role === "super_admin") return "Super Admin";
    if (role === "admin") return "Admin";
    return "Agent";
  };

  return (
    <div className="flex min-h-screen bg-background">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <button
          type="button"
          aria-label="Close navigation overlay"
          tabIndex={-1}
          className="fixed inset-0 bg-black/50 z-20 lg:hidden"
          onClick={closeSidebar}
        />
      )}

      {/* Notifications overlay */}
      {notifOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setNotifOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        id="portal-sidebar"
        ref={sidebarRef}
        tabIndex={-1}
        aria-label="Portal navigation"
        className={`
          portal-sidebar fixed lg:sticky lg:top-0 z-30 flex flex-col h-screen transition-all duration-300
          ${collapsed ? "w-14" : "w-56"}
          ${sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}
        `}
        style={{
          background: "var(--sidebar)",
          color: "var(--sidebar-foreground)",
        }}
      >
        {/* Logo */}
        <div className="flex items-center gap-2.5 px-3 py-4 border-b border-sidebar-border">
          <div
            className="flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center font-bold text-xs"
            style={{
              background: "var(--primary)",
              color: "var(--primary-foreground)",
            }}
          >
            JLT
          </div>
          {!collapsed && (
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-sidebar-foreground truncate">
                JLT Group
              </p>
              <p className="text-xs opacity-60 truncate">Booking Portal</p>
            </div>
          )}
          <button
            type="button"
            aria-label={
              desktopCollapsed ? "Expand sidebar" : "Collapse sidebar"
            }
            aria-expanded={!desktopCollapsed}
            aria-controls="portal-sidebar"
            onClick={() => setDesktopCollapsed(!desktopCollapsed)}
            className="hidden lg:flex p-1 rounded hover:bg-sidebar-accent text-sidebar-foreground opacity-60 hover:opacity-100 flex-shrink-0"
          >
            {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            aria-label="Close navigation"
            onClick={closeSidebar}
            className="portal-menu-button lg:hidden p-1 rounded hover:bg-sidebar-accent text-sidebar-foreground"
          >
            <X size={14} />
          </button>
        </div>

        {/* User info */}
        {!collapsed && (
          <div className="px-3 py-2.5 border-b border-sidebar-border">
            <p className="text-xs font-medium text-sidebar-foreground truncate">
              {user?.name}
            </p>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              <span
                className="inline-block text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                style={roleBadgeStyle(user?.role)}
              >
                {roleLabel(user?.role)}
              </span>
              {isAdminUser && isAgentView && (
                <span
                  className="inline-block text-[10px] px-1.5 py-0.5 rounded-full font-medium border"
                  style={{
                    background: "transparent",
                    color: "var(--primary)",
                    borderColor: "var(--primary)",
                  }}
                >
                  Agent View
                </span>
              )}
            </div>
          </div>
        )}

        {/* Nav groups */}
        <nav className="portal-sidebar-scroll flex-1 px-2 py-3 space-y-1 overflow-y-auto">
          {visibleNavGroups.map(group => (
            <SidebarGroup
              key={group.label}
              group={group}
              location={location}
              collapsed={collapsed}
              onNavigate={() => setSidebarOpen(false)}
              unreadMessageCount={
                isAdminUser && !isAgentView
                  ? unreadMessageCount
                  : agentUnansweredCount
              }
              overdueCount={overdueCount}
              preferenceScope={sidebarPreferenceScope}
            />
          ))}
        </nav>

        {/* Open Orbit button — admins always; agents only if orbitEnabled is true */}
        {orbitEnabled && !readOnly && <OpenCrmButton collapsed={collapsed} />}

        {/* View switcher */}
        {isAdminUser && (
          <div className="px-2 pb-1 border-t border-sidebar-border pt-2">
            <button
              onClick={handleSwitchView}
              title={isAgentView ? "Switch to Admin View" : "My Agent View"}
              aria-label={
                isAgentView ? "Switch to Admin View" : "My Agent View"
              }
              className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium transition-colors ${collapsed ? "justify-center" : ""}`}
              style={{
                color: "var(--primary)",
                background: "var(--secondary)",
              }}
            >
              <ArrowLeftRight size={16} />
              {!collapsed && (
                <span>
                  {isAgentView ? "Switch to Admin View" : "My Agent View"}
                </span>
              )}
            </button>
          </div>
        )}

        {/* Profile + Logout */}
        <div className="px-2 py-2 border-t border-sidebar-border space-y-0.5">
          <Link
            href="/profile"
            title="My Profile"
            aria-label="My Profile"
            className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium text-sidebar-foreground hover:bg-sidebar-accent opacity-70 hover:opacity-100 transition-colors ${collapsed ? "justify-center" : ""}`}
            onClick={() => setSidebarOpen(false)}
          >
            <UserCircle size={16} />
            {!collapsed && <span>My Profile</span>}
          </Link>
          {!readOnly && (
            <Link
              href="/security"
              title="Security"
              aria-label="Security"
              aria-current={location === "/security" ? "page" : undefined}
              className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium text-sidebar-foreground hover:bg-sidebar-accent opacity-70 hover:opacity-100 transition-colors ${collapsed ? "justify-center" : ""}`}
              onClick={() => setSidebarOpen(false)}
            >
              <Key size={16} />
              {!collapsed && <span>Security</span>}
            </Link>
          )}
          <Link
            href="/my-agreements"
            title="Agreements & Policies"
            aria-label="Agreements & Policies"
            aria-current={location === "/my-agreements" ? "page" : undefined}
            className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium transition-colors ${
              location === "/my-agreements"
                ? "bg-sidebar-primary text-sidebar-primary-foreground"
                : "text-sidebar-foreground hover:bg-sidebar-accent opacity-70 hover:opacity-100"
            } ${collapsed ? "justify-center" : ""}`}
            onClick={() => setSidebarOpen(false)}
          >
            <Shield size={16} />
            {!collapsed && <span>Agreements & Policies</span>}
          </Link>
          <button
            onClick={logout}
            aria-label="Sign Out"
            className={`flex items-center gap-2.5 w-full px-2.5 py-2 rounded-lg text-sm font-medium text-sidebar-foreground hover:bg-sidebar-accent opacity-70 hover:opacity-100 transition-colors ${collapsed ? "justify-center" : ""}`}
          >
            <LogOut size={16} />
            {!collapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div ref={contentRef} className="flex-1 flex flex-col min-w-0">
        {/* Top bar */}
        <header
          className={`portal-header sticky top-0 ${notifOpen ? "z-50" : "z-10"} bg-card border-b border-border shadow-sm`}
        >
          {/* Primary row */}
          <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <button
              ref={openerRef}
              type="button"
              aria-label="Open navigation"
              aria-expanded={sidebarOpen}
              aria-controls="portal-sidebar"
              onClick={() => {
                setNotifOpen(false);
                setSidebarOpen(true);
              }}
              className="portal-menu-button lg:hidden p-2 rounded-lg hover:bg-muted"
            >
              <Menu size={18} />
            </button>

            {collapsed && isAgentNavigation && (
              <button
                type="button"
                aria-label="Expand sidebar"
                onClick={() => setDesktopCollapsed(false)}
                className="hidden lg:flex items-center gap-2 rounded-lg border border-sidebar-border bg-secondary px-3 py-2 text-xs font-bold text-primary transition-colors hover:bg-sidebar-accent"
              >
                <Menu size={16} /> Explore portal
              </button>
            )}

            {isAdminUser && isAgentView && (
              <div
                className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium"
                style={{
                  background: "var(--secondary)",
                  color: "var(--primary)",
                  border: "1px solid var(--sidebar-border)",
                }}
              >
                <ArrowLeftRight size={11} />
                My Agent View
              </div>
            )}

            <div className="portal-shell-brand hidden md:flex">
              <strong>JLT Portal</strong>
              <span>
                {isOnboardingAgent
                  ? "Getting started"
                  : isAgentNavigation
                    ? "Your agent workspace"
                    : "Team workspace"}
              </span>
            </div>
            <div className="flex-1 flex min-w-0 items-center justify-end px-2">
              <GlobalSearch />
            </div>
            <AgentMomentumIndicator
              user={user}
              profile={myProfile}
              readOnly={readOnly}
            />

            {/* Notification bell */}
            <div className="relative">
              <button
                onClick={handleBellClick}
                className="relative p-2 rounded-lg hover:bg-muted"
                aria-label="Notifications"
                aria-expanded={notifOpen}
              >
                <Bell size={18} />
                {unreadCount > 0 && (
                  <span
                    className="absolute -top-1 -right-1 w-4 h-4 rounded-full text-[10px] flex items-center justify-center font-bold"
                    style={{
                      background: "var(--primary)",
                      color: "var(--primary-foreground)",
                    }}
                  >
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </button>

              {/* Notifications dropdown */}
              {notifOpen && (
                <div
                  className="absolute right-0 top-full mt-2 w-80 sm:w-96 rounded-xl shadow-xl border bg-card overflow-hidden z-[60]"
                  onClick={e => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between px-4 py-3 border-b">
                    <h3 className="font-semibold text-sm">Notifications</h3>
                    <button
                      type="button"
                      aria-label="Close notifications"
                      onClick={() => setNotifOpen(false)}
                      className="p-1 rounded hover:bg-muted"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="max-h-[70vh] overflow-y-auto divide-y">
                    {!notifications || notifications.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-10 text-center text-muted-foreground">
                        <Bell size={24} className="mb-2 opacity-30" />
                        <p className="text-sm">You're all caught up</p>
                      </div>
                    ) : (
                      notifications.map(n => (
                        <div
                          key={n.id}
                          className={`px-4 py-3 hover:bg-muted/50 transition-colors ${
                            (n as any).isUrgent
                              ? "bg-orange-50 border-l-2 border-l-orange-500"
                              : !n.isRead
                                ? "bg-secondary border-l-2 border-l-primary"
                                : ""
                          }`}
                        >
                          {n.linkUrl ? (
                            <Link
                              href={n.linkUrl}
                              onClick={() => setNotifOpen(false)}
                            >
                              <NotifItem n={n} />
                            </Link>
                          ) : (
                            <NotifItem n={n} />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                  {!readOnly && notifications && notifications.length > 0 && (
                    <div className="px-4 py-2 border-t text-center">
                      <button
                        onClick={() => markRead.mutate()}
                        className="text-xs text-muted-foreground hover:text-foreground"
                      >
                        Mark all as read
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Urgent stats bar — admin only */}
          {urgentStats.length > 0 && (
            <div className="flex items-center gap-1 px-4 pb-2 overflow-x-auto">
              {urgentStats.map(({ label, value, href, color, bg }) => (
                <Link key={label} href={href}>
                  <div
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold cursor-pointer transition-opacity hover:opacity-80 whitespace-nowrap ${value === 0 ? "opacity-40" : ""}`}
                    style={{
                      background: value > 0 ? bg : "#f3f4f6",
                      color: value > 0 ? color : "#9ca3af",
                    }}
                  >
                    <span className="font-bold tabular-nums">{value}</span>
                    <span>{label}</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
          <ReadOnlyAccountBanner readOnly={readOnly} />
        </header>

        {/* Orbit switch-over countdown banner — shown to all logged-in users */}
        <OrbitCountdownBanner />
        {/* Terms signing banner — shown to agents with unsigned active terms */}
        {!readOnly && <TermsSigningBanner />}

        {/* Page content */}
        <main
          data-portal-primary-scroll-root
          className="portal-main flex-1 p-4 md:p-6 overflow-auto"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

function NotifItem({
  n,
}: {
  n: { message: string; createdAt: Date; isRead: boolean; isUrgent?: boolean };
}) {
  return (
    <div className="space-y-0.5 cursor-pointer">
      {n.isUrgent && (
        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-orange-700 bg-orange-100 rounded px-1.5 py-0.5 mb-0.5">
          ⚠ Urgent — Action Required
        </span>
      )}
      <p
        className={`text-sm leading-snug ${n.isUrgent ? "font-semibold text-orange-900" : !n.isRead ? "font-medium text-foreground" : "text-muted-foreground"}`}
      >
        {n.message}
      </p>
      <p className="text-xs text-muted-foreground flex items-center gap-1">
        <Clock size={10} />
        {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}
      </p>
    </div>
  );
}
