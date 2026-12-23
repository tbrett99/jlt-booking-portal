// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "agent",
  resourceAccess: true,
  active: true,
  isAgentView: false,
  location: "/my-agreements",
  logout: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 99, name: "Account holder", role: state.role },
    logout: state.logout,
  }),
}));
vi.mock("@/contexts/ViewModeContext", () => ({
  useViewMode: () => ({ isAgentView: state.isAgentView, setViewMode: vi.fn() }),
}));
vi.mock("@/components/GlobalSearch", () => ({ default: () => null }));
vi.mock("@/components/TermsSigningBanner", () => ({
  TermsSigningBanner: () => null,
}));
vi.mock("@/components/portal-redesign/AgentMomentumIndicator", () => ({
  AgentMomentumIndicator: () => null,
}));
vi.mock("@/pages/staff/StaffWorkspace", () => ({
  useStaffAccess: () => ({ access: { instructor: false, engagement: false } }),
}));
vi.mock("wouter", async () => {
  const { createElement } = await import("react");
  return {
    Link: ({ href, children, ...props }: any) =>
      createElement("a", { href, ...props }, children),
    useLocation: () => [state.location, vi.fn()],
  };
});
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useMutation")
            return () => ({
              mutate: state.mutate,
              mutateAsync: state.mutate,
              isPending: false,
            });
          if (key === "useQuery")
            return () => ({
              data:
                path === "notes.myUnansweredThreads"
                  ? []
                  : path === "crm.agentCrm.getMyProfile"
                    ? { orbitEnabled: true }
                    : undefined,
              refetch: vi.fn(),
            });
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});

import PortalLayout from "./PortalLayout";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";

const source = readFileSync(
  resolve(process.cwd(), "client/src/components/PortalLayout.tsx"),
  "utf8"
);
const app = readFileSync(resolve(process.cwd(), "client/src/App.tsx"), "utf8");

let root: Root;
let container: HTMLDivElement;
let desktop: boolean;
let mediaListeners: Set<() => void>;
let previousOverflow: string;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network is forbidden in navigation tests");
    })
  );
  desktop = true;
  mediaListeners = new Set();
  // Exercise the actual drawer hook, rather than relying on happy-dom's default viewport.
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return desktop;
    },
    addEventListener: (_: string, listener: () => void) =>
      mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      mediaListeners.delete(listener),
  }));
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = "auto";
  window.localStorage.clear();
  window.sessionStorage.clear();
  state.role = "agent";
  state.isAgentView = false;
  state.location = "/incentives";
  state.resourceAccess = true;
  state.active = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mediaListeners.size).toBe(0);
  expect(document.body.style.overflow).toBe("auto");
  expect(state.mutate).not.toHaveBeenCalled();
  expect(state.logout).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  document.body.style.overflow = previousOverflow;
  vi.unstubAllGlobals();
});
async function render(collapsed?: boolean, businessStaff = false) {
  const page = React.createElement(PortalLayout, {
    children: React.createElement("main", null, "Personal page"),
  });
  const content = businessStaff
    ? React.createElement(BusinessStaffPortalProvider, {
        authority: {
          managed: true,
          active: state.active,
          owner: { name: "Business owner" },
          membership: {
            permissions: {
              ...DEFAULT_BUSINESS_STAFF_PERMISSIONS,
              resourceAccess: state.resourceAccess,
            },
          },
        } as any,
        children: page,
      })
    : page;
  await act(async () => root.render(content));
  const aside = container.querySelector("aside")!;
  if (
    collapsed !== undefined &&
    aside.classList.contains("w-14") !== collapsed
  ) {
    const label = collapsed ? "Collapse sidebar" : "Expand sidebar";
    const toggle = aside.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`
    )!;
    await act(async () => toggle.click());
  }
  return aside;
}
async function resize(isDesktop: boolean) {
  await act(async () => {
    desktop = isDesktop;
    mediaListeners.forEach(listener => listener());
    window.dispatchEvent(new Event("resize"));
  });
}
function agreementsLink() {
  const links = container.querySelectorAll<HTMLAnchorElement>(
    'a[href="/my-agreements"]'
  );
  expect(links).toHaveLength(1);
  return links[0];
}

describe("incentives navigation preserves role boundaries", () => {
  it.each(["agent", "admin", "super_admin"])(
    "shows published incentives for %s",
    async role => {
      state.role = role;
      await render(false);
      expect(container.querySelector('a[href="/incentives"]')).toBeTruthy();
      expect(container.querySelector('a[href="/suppliers"]')).toBeTruthy();
      expect(
        !!container.querySelector('a[href="/admin/supplier-incentives"]')
      ).toBe(role !== "agent");
    }
  );
  it.each(["admin", "super_admin"])(
    "keeps %s My Agent View read-only in its navigation",
    async role => {
      state.role = role;
      state.isAgentView = true;
      await render(false);
      expect(container.querySelector('a[href="/incentives"]')).toBeTruthy();
      expect(
        container.querySelector('a[href="/admin/supplier-incentives"]')
      ).toBeNull();
    }
  );
  it.each([true, false])(
    "uses restricted resource authority, resources=%s",
    async resourceAccess => {
      state.resourceAccess = resourceAccess;
      await render(false, true);
      expect(
        container.querySelector("[data-business-staff-portal]")
      ).toBeTruthy();
      expect(!!container.querySelector('a[href="/incentives"]')).toBe(
        resourceAccess
      );
      expect(
        container.querySelector('a[href="/admin/supplier-incentives"]')
      ).toBeNull();
    }
  );
  it("hides resources for inactive managed staff even with stored permission", async () => {
    state.active = false;
    await render(false, true);
    expect(container.querySelector('a[href="/incentives"]')).toBeNull();
  });
  it("adds exactly four authenticated incentives destinations and one admin route", () => {
    const publicStart = app.indexOf("if (!user) {");
    const classificationStart = app.indexOf('if (user.role === "agent") {');
    expect(app.slice(publicStart, classificationStart)).not.toContain(
      'path="/incentives"'
    );
    expect(app.match(/<Route\s+path="\/incentives"/g)).toHaveLength(4);
    expect(
      app.match(/<Route\s+path="\/admin\/supplier-incentives"/g)
    ).toHaveLength(1);
    expect(app).toMatch(
      /resourcesAvailable && \(\s*<Route path="\/incentives" component={Incentives}/
    );
  });
});
