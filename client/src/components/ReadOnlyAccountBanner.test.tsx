// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  readOnly: undefined as boolean | undefined,
  role: "super_admin",
  isAgentView: false,
  location: "/dashboard",
  logout: vi.fn(),
  setViewMode: vi.fn(),
  navigate: vi.fn(),
  markRead: vi.fn(),
  sso: vi.fn(),
  ssoHook: vi.fn(),
  otherMutation: vi.fn(),
  readControl: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network is forbidden in read-only UI tests");
  }),
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: 99,
      name: "Test account",
      role: state.role,
      ...(state.readOnly === undefined ? {} : { readOnly: state.readOnly }),
    },
    logout: state.logout,
  }),
}));
vi.mock("@/contexts/ViewModeContext", () => ({
  useViewMode: () => ({
    isAgentView: state.isAgentView,
    setViewMode: state.setViewMode,
  }),
}));
vi.mock("@/components/GlobalSearch", () => ({
  default: () =>
    React.createElement("input", { "aria-label": "Search portal" }),
}));
vi.mock("@/components/TermsSigningBanner", () => ({
  TermsSigningBanner: () =>
    React.createElement(
      "div",
      { "data-testid": "terms-signing" },
      "Sign terms"
    ),
}));
vi.mock("@/pages/staff/StaffWorkspace", () => ({
  useStaffAccess: () => ({ access: { instructor: false, engagement: false } }),
}));
vi.mock("@/pages/business/BusinessStaffPortalLayout", () => ({
  useBusinessStaffPortalAuthority: () => null,
  BusinessStaffPortalLayout: ({ children }: { children: React.ReactNode }) =>
    children,
}));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
  useLocation: () => [state.location, state.navigate],
}));
vi.mock("@/lib/trpc", () => {
  const data: Record<string, unknown> = {
    "notifications.unreadCount": 2,
    "notifications.myNotifications": [
      {
        id: 1,
        message: "Test notification",
        createdAt: new Date("2026-01-01"),
        isRead: false,
      },
    ],
    "notes.myUnansweredThreads": [],
    "dashboard.urgentCounts": { commissionDueCount: 3, newSignUpsCount: 2 },
  };
  const node = (path = ""): any =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useMutation")
            return () => {
              if (path === "sso.generateToken") state.ssoHook();
              const mutate =
                path === "notifications.markRead"
                  ? state.markRead
                  : path === "sso.generateToken"
                    ? state.sso
                    : state.otherMutation;
              return { mutate, mutateAsync: mutate, isPending: false };
            };
          if (key === "useQuery")
            return () => ({ data: data[path], refetch: vi.fn() });
          throwIfUnsafe(key);
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  function throwIfUnsafe(key: string) {
    if (key === "then")
      throw new Error("No live RPC clients may be created in UI tests");
  }
  return { trpc: node() };
});

import PortalLayout from "./PortalLayout";
import { ReadOnlyAccountBanner } from "./ReadOnlyAccountBanner";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        state.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        state.network();
      }
    }
  );
  window.localStorage.clear();
  window.sessionStorage.clear();
  state.readOnly = undefined;
  state.role = "super_admin";
  state.isAgentView = false;
  state.location = "/dashboard";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  expect(state.sso).not.toHaveBeenCalled();
  expect(state.otherMutation).not.toHaveBeenCalled();
  expect(state.logout).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

async function renderPortal(
  children: React.ReactNode = React.createElement("div", null, "Read page")
) {
  await act(async () =>
    root.render(React.createElement(PortalLayout, { children }))
  );
}
function button(label: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(
    node =>
      node.textContent?.trim() === label ||
      node.getAttribute("aria-label") === label
  );
}
async function click(node: HTMLElement | undefined | null) {
  expect(node).toBeTruthy();
  await act(async () => node!.click());
}
async function openGroups() {
  for (const node of Array.from(
    container.querySelectorAll<HTMLButtonElement>(
      'nav button[aria-expanded="false"]'
    )
  )) {
    await click(node);
  }
}
function navLink(href: string) {
  return container.querySelector<HTMLAnchorElement>(`nav a[href="${href}"]`);
}

describe("ReadOnlyAccountBanner", () => {
  it.each([undefined, false])(
    "renders no DOM when readOnly=%s",
    async readOnly => {
      await act(async () =>
        root.render(React.createElement(ReadOnlyAccountBanner, { readOnly }))
      );
      expect(container.innerHTML).toBe("");
    }
  );

  it("clearly explains read access and restrictions without a blocking or dismissible control", async () => {
    await act(async () =>
      root.render(
        React.createElement(ReadOnlyAccountBanner, { readOnly: true })
      )
    );
    const banner = container.querySelector(
      '[role="status"][aria-label="Read-only access"]'
    );
    expect(banner?.textContent).toContain("Limited content access.");
    expect(banner?.textContent).toContain("Browse, search and export data.");
    expect(banner?.textContent).toContain("write email drafts and publish");
    expect(banner?.textContent).toContain("your own community posts");
    expect(banner?.textContent).toContain("Campaign sends, payments, other changes");
    expect(banner?.textContent).toContain(
      "Orbit sign-in and impersonation are not permitted"
    );
    expect(banner?.querySelector("button")).toBeNull();
    expect(banner?.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true"
    );
  });
});

describe("read-only UI in the actual PortalLayout header", () => {
  it("mounts one persistent status banner in the real header, including nested PortalLayouts", async () => {
    state.readOnly = true;
    await renderPortal(
      React.createElement(PortalLayout, { children: "Nested read page" })
    );
    expect(container.querySelectorAll("header")).toHaveLength(1);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(
      container.querySelector('header [aria-label="Read-only access"]')
    ).toBeTruthy();
    expect(container.querySelector("main")?.textContent).toContain(
      "Nested read page"
    );
  });

  it("keeps all ordinary admin read-page links, while hiding the explicit CSV import shortcut", async () => {
    await renderPortal();
    await openGroups();
    const ordinaryHrefs = Array.from(
      container.querySelectorAll<HTMLAnchorElement>("nav a")
    ).map(node => node.getAttribute("href"));
    state.readOnly = true;
    await renderPortal();
    const readOnlyHrefs = Array.from(
      container.querySelectorAll<HTMLAnchorElement>("nav a")
    ).map(node => node.getAttribute("href"));
    expect(readOnlyHrefs).toEqual(
      ordinaryHrefs.filter(href => href !== "/import")
    );
    for (const href of [
      "/pipeline",
      "/amendments/pipeline",
      "/refunds/pipeline",
      "/admin/calendar",
      "/commission-due",
      "/commissions-admin",
      "/remittance",
      "/crm/agents",
      "/crm/memberships",
      "/crm/orbit-access",
      "/crm/prospects",
      "/users",
      "/reports",
      "/super-admin",
      "/admin/management-hq",
    ])
      expect(navLink(href), href).toBeTruthy();
    expect(navLink("/import")).toBeNull();
    expect(state.markRead).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "does not mount Orbit SSO for read-only accounts, collapsed=%s",
    async collapsed => {
      state.readOnly = true;
      await renderPortal();
      if (collapsed)
        await click(
          container.querySelector<HTMLButtonElement>("aside button.lg\\:flex")
        );
      expect(container.querySelector('button[title="Open Orbit"]')).toBeNull();
      expect(state.ssoHook).not.toHaveBeenCalled();
    }
  );

  it.each(["admin", "super_admin", "agent"])(
    "leaves existing writable %s UI unchanged when the capability is absent or false",
    async role => {
      state.role = role;
      await renderPortal();
      const ordinaryMarkup = container.innerHTML;
      state.readOnly = false;
      await renderPortal();
      expect(container.innerHTML).toBe(ordinaryMarkup);
      expect(
        container.querySelector('[aria-label="Read-only access"]')
      ).toBeNull();
      expect(
        container.querySelector('[data-testid="terms-signing"]')
      ).toBeTruthy();
      if (role !== "agent") {
        expect(
          container.querySelector('button[title="Open Orbit"]')
        ).toBeTruthy();
        await openGroups();
        expect(navLink("/import")).toBeTruthy();
      }
    }
  );

  it("opens and reads notifications without marking them read on a restricted account", async () => {
    state.readOnly = true;
    await renderPortal();
    await click(button("Notifications"));
    expect(container.textContent).toContain("Test notification");
    expect(button("Mark all as read")).toBeUndefined();
    expect(state.markRead).not.toHaveBeenCalled();
  });

  it("preserves writable admins' existing automatic and explicit mark-read behavior", async () => {
    await renderPortal();
    await click(button("Notifications"));
    expect(state.markRead).toHaveBeenCalledTimes(1);
    await click(button("Mark all as read"));
    expect(state.markRead).toHaveBeenCalledTimes(2);
  });

  it("keeps search, navigation, filters, tabs, pagination and read exports usable without blanket disabling", async () => {
    state.readOnly = true;
    const labels = ["Filter", "Overview tab", "Next page", "Export CSV"];
    await renderPortal(
      React.createElement(
        "section",
        null,
        React.createElement("input", { "aria-label": "Page search" }),
        ...labels.map(label =>
          React.createElement(
            "button",
            { key: label, onClick: state.readControl },
            label
          )
        )
      )
    );
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Search portal"]')
        ?.disabled
    ).toBe(false);
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Page search"]')
        ?.disabled
    ).toBe(false);
    for (const label of labels) {
      expect(button(label)?.disabled).toBe(false);
      await click(button(label));
    }
    expect(state.readControl).toHaveBeenCalledTimes(labels.length);
    await click(button("Commissions & Payments"));
    expect(navLink("/commission-due")).toBeTruthy();
    expect(
      container.querySelector('header a[href="/commission-due"]')
    ).toBeTruthy();
    expect(state.markRead).not.toHaveBeenCalled();
  });

  it("keeps agent-view reading but removes its obvious booking write entries only when read-only", async () => {
    state.readOnly = true;
    state.isAgentView = true;
    await renderPortal();
    for (const href of [
      "/bookings/new",
      "/request-amendment",
      "/cancel-booking",
    ]) {
      expect(navLink(href)).toBeNull();
    }
    for (const href of [
      "/my-bookings",
      "/my-requests",
      "/commissions",
      "/commission-timeline",
    ]) {
      expect(navLink(href)).toBeTruthy();
    }
    expect(container.querySelector('[data-testid="terms-signing"]')).toBeNull();
    expect(button("Switch to Admin View")).toBeTruthy();
    expect(state.markRead).not.toHaveBeenCalled();
  });
});
