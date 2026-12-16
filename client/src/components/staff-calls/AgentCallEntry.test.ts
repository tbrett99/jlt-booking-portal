// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  role: "agent",
  agentView: false,
  location: "/dashboard",
  writes: vi.fn(),
  navigate: vi.fn(),
  reads: [] as string[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: 3,
      name: "Example Agent",
      role: state.role,
      isActive: true,
      portalStatus: "active",
    },
    logout: state.writes,
  }),
}));
vi.mock("@/contexts/ViewModeContext", () => ({
  useViewMode: () => ({
    isAgentView: state.agentView,
    setViewMode: state.writes,
  }),
}));
vi.mock("@/components/GlobalSearch", () => ({ default: () => null }));
vi.mock("@/components/TermsSigningBanner", () => ({
  TermsSigningBanner: () => null,
}));
vi.mock("@/components/CompetitionsWidget", () => ({
  CompetitionsWidget: () => null,
}));
vi.mock("@/pages/staff/StaffWorkspace", () => ({
  useStaffAccess: () => ({ access: { instructor: false, engagement: false } }),
}));
vi.mock("wouter", async () => ({
  Link: ({ href, children, ...props }: any) =>
    React.createElement(
      "a",
      {
        href,
        ...props,
        onClick: (event: React.MouseEvent) => {
          event.preventDefault();
          state.navigate(href);
        },
      },
      children
    ),
  useLocation: () => [state.location, state.navigate],
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useMutation")
            return () => ({
              mutate: state.writes,
              mutateAsync: state.writes,
              isPending: false,
            });
          if (key === "useQuery")
            return () => {
              state.reads.push(path);
              return {
                data: path.endsWith("unreadCount")
                  ? 0
                  : path === "crm.agentCrm.getMyProfile"
                    ? { orbitEnabled: false }
                    : path === "reimbursements.agentOutstandingSummary"
                      ? {
                          flightRequests: [],
                          amendments: [],
                          reimbursements: [],
                          refunds: [],
                          cancellations: [],
                        }
                      : [],
                refetch: vi.fn(),
                isError: false,
                isLoading: false,
              };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});
import PortalLayout from "@/components/PortalLayout";
import AgentDashboard from "@/pages/agent/AgentDashboard";
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("No network in entry-point tests");
    })
  );
  state.role = "agent";
  state.agentView = false;
  state.location = "/dashboard";
  state.reads = [];
  localStorage.clear();
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.writes).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
async function render(node: React.ReactNode) {
  await act(async () => root.render(node));
}
describe("discoverable support call entry points", () => {
  it.each([
    ["agent", false],
    ["admin", true],
    ["super_admin", true],
  ] as const)(
    "pins the call destination for %s with agent view=%s even when Communication was saved closed",
    async (role, agentView) => {
      state.role = role;
      state.agentView = agentView;
      localStorage.setItem(
        `jlt-sidebar:3:${role}:${agentView ? "agent" : "admin"}:communication`,
        "closed"
      );
      await render(
        React.createElement(PortalLayout, {
          children: React.createElement("main", null, "Agent page"),
        })
      );
      const links = container.querySelectorAll<HTMLAnchorElement>(
        'aside a[href="/my-calls"]'
      );
      expect(links).toHaveLength(1);
      const aside = container.querySelector("aside")!;
      const toggle = [...aside.querySelectorAll("button")].find(item =>
        item.classList.contains("lg:flex")
      )!;
      if (aside.classList.contains("w-14"))
        await act(async () => toggle.click());
      expect(
        container.querySelector('aside a[href="/my-calls"]')?.textContent
      ).toContain("My Support Calls");
      expect(
        [...aside.querySelectorAll("button")].some(
          item => item.textContent === "Support"
        )
      ).toBe(false);
    }
  );
  it.each([
    ["agent", false],
    ["admin", true],
    ["super_admin", true],
  ] as const)(
    "restores the intentional dashboard call-booking entry for %s with agent view=%s without booking while closed",
    async (role, agentView) => {
      state.role = role;
      state.agentView = agentView;
      await render(React.createElement(AgentDashboard));
      const header = container.querySelector("section")!;
      const entry = header.querySelector<HTMLAnchorElement>(
        'a[href="/my-calls?book=1"]'
      );
      expect(entry?.textContent).toContain("Book a support call");
      expect(
        container.querySelectorAll('a[href="/my-calls?book=1"]')
      ).toHaveLength(1);
      for (const token of ["bg-[#25736F]", "hover:bg-[#1D5C59]", "text-white"])
        expect(entry?.classList.contains(token)).toBe(true);
      expect(container.querySelector("form")).toBeNull();
      expect(state.reads.some(path => path.startsWith("staffCalls."))).toBe(
        false
      );
      expect(state.navigate).not.toHaveBeenCalled();
      const supportRails = container.querySelectorAll('aside[aria-label="Community, learning and support"]');
      expect(supportRails).toHaveLength(1);
      const supportRail = supportRails[0];
      const bookingWork = container.querySelector('[aria-label="Booking work and actions"]');
      expect(bookingWork).toBeTruthy();
      expect(bookingWork!.parentElement).toBe(supportRail.parentElement);
      expect(bookingWork!.nextElementSibling).toBe(supportRail);
      expect(header.compareDocumentPosition(supportRail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const supportSection = supportRail.querySelector('section[aria-labelledby="agent-support-title"]');
      expect(supportSection).toBeTruthy();
      expect(supportSection!.querySelectorAll('a[href="/messages"]')).toHaveLength(1);
      expect(
        supportSection!.querySelector('a[href="/messages"]')?.textContent
      ).toContain("Message support");
      expect(
        header.querySelector('a[href="/my-bookings"]')?.textContent
      ).toContain("My bookings");
      await act(async () => entry!.click());
      expect(state.navigate).toHaveBeenCalledTimes(1);
      expect(state.navigate).toHaveBeenCalledWith("/my-calls?book=1");
      expect(state.reads.some(path => path.startsWith("staffCalls."))).toBe(
        false
      );
      expect(state.writes).not.toHaveBeenCalled();
    }
  );
  it("adds the preview route without adding a public route or changing identity guards", () => {
    const app = readFileSync(
      resolve(process.cwd(), "client/src/App.tsx"),
      "utf8"
    );
    const preview = app.slice(
      app.indexOf("if (isAdminUser && isAgentView) {"),
      app.indexOf("// Admin / Super Admin — default admin view")
    );
    expect(preview).toContain(
      '<Route path="/my-calls" component={AgentCalls} />'
    );
    expect(
      app.slice(
        app.indexOf("if (!user) {"),
        app.indexOf('if (user.role === "agent") {')
      )
    ).not.toContain('path="/my-calls"');
  });
});
