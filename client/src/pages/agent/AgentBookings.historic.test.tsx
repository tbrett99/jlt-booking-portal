// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  hooks: [] as string[],
  mutations: [] as { path: string; input: any }[],
  orbitEnabled: true,
}));
vi.mock("@/components/PortalLayout", () => ({ SidebarGroup: () => null }));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useLocation: () => ["/my-bookings", vi.fn()],
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useQuery") return () => {
        mock.hooks.push(path);
        return {
          data: path === "crm.agentCrm.getMyProfile" ? { orbitEnabled: mock.orbitEnabled } : [],
          isLoading: false,
          isError: false,
        };
      };
      if (key === "useMutation") return () => {
        mock.hooks.push(path);
        return { isPending: false, mutateAsync: async (input: any) => {
          mock.mutations.push({ path, input });
          return { ssoUrl: "https://orbit.example.test/sso" };
        } };
      };
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});

import AgentBookings from "./AgentBookings";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";

let container: HTMLDivElement;
let root: Root;
function authority(overrides: Record<string, any> = {}, permissionOverrides: Record<string, boolean> = {}) {
  return {
    managed: true,
    active: true,
    owner: { name: "Business owner" },
    membership: { permissions: { ...DEFAULT_BUSINESS_STAFF_PERMISSIONS, ...permissionOverrides } },
    ...overrides,
  } as any;
}
async function render(staffAuthority?: any) {
  const page = React.createElement(AgentBookings);
  await act(async () => root.render(staffAuthority === undefined ? page : React.createElement(
    BusinessStaffPortalProvider, { authority: staffAuthority, children: page },
  )));
}
function footerLink() {
  const links = container.querySelectorAll<HTMLAnchorElement>('a[href="/bookings/new"]');
  expect(links).toHaveLength(1);
  const link = links[0];
  expect(link.textContent).toBe("Register a historic booking");
  expect(link.closest("header, nav, button, [role=button]")).toBeNull();
  const page = container.querySelector("[data-portal-route-content]")!;
  const footer = page.lastElementChild!;
  expect(footer.contains(link)).toBe(true);
  expect(footer.textContent).toContain("New or recent bookings must be added and registered in Orbit.");
  expect(`${footer.className} ${link.className}`).toMatch(/text-(xs|sm)/);
  expect(`${footer.className} ${link.className}`).toContain("text-muted-foreground");
  expect(page.firstElementChild?.contains(link)).toBe(false);
  expect(Array.from(page.querySelectorAll("section")).some(section => section.contains(link))).toBe(false);
  return link;
}
function button(text: string) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find(item => item.textContent?.trim() === text);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in historic booking tests"); }));
  vi.spyOn(window, "open").mockImplementation(() => null);
  mock.hooks = [];
  mock.mutations = [];
  mock.orbitEnabled = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("historic registration entry in the mounted booking centre", () => {
  it("gives ordinary agents one quiet bottom link, without replacing requests or their Orbit SSO button", async () => {
    await render();
    footerLink();
    expect(container.querySelector('a[href="/request-amendment"]')).toBeTruthy();
    expect(container.querySelector('a[href="/flight-requests"]')).toBeTruthy();
    expect(container.querySelector('a[href="/cancel-booking"]')).toBeTruthy();
    expect(button("Open Orbit")).toBeTruthy();
    expect(mock.mutations).toEqual([]);
    await act(async () => button("Open Orbit")!.click());
    expect(mock.mutations).toEqual([{ path: "sso.generateToken", input: undefined }]);
    expect(window.open).toHaveBeenCalledWith("https://orbit.example.test/sso", "_blank", "noopener,noreferrer");
  });

  it("retains the footer when an ordinary account has no Orbit-enabled profile", async () => {
    mock.orbitEnabled = false;
    await render();
    footerLink();
    expect(button("Open Orbit")).toBeUndefined();
    expect(mock.mutations).toEqual([]);
  });

  it("uses real owner-approved staff access and preserves staff's own Orbit login without owner SSO or financial hooks", async () => {
    await render(authority());
    footerLink();
    const orbit = container.querySelector<HTMLAnchorElement>('a[href="https://orbit.thejltgroup.co.uk"]');
    expect(orbit?.textContent).toContain("Open your Orbit login");
    expect(orbit?.target).toBe("_blank");
    expect(orbit?.rel).toContain("noopener");
    expect(container.querySelector('a[href="/request-amendment"]')).toBeTruthy();
    expect(mock.hooks).not.toContain("sso.generateToken");
    expect(mock.hooks).not.toContain("crm.agentCrm.getMyProfile");
    expect(mock.hooks).not.toContain("commissionClaims.myTopUpRequests");
    expect(mock.mutations).toEqual([]);
  });

  it("hides historic registration and management requests from real read-only staff, retaining viewing and Orbit", async () => {
    await render(authority({}, { manageBookings: false }));
    expect(container.querySelector('a[href="/bookings/new"]')).toBeNull();
    expect(container.textContent).not.toContain("Register a historic booking");
    expect(container.textContent).toContain("Read-only booking access.");
    expect(container.querySelector('[aria-label="Search my bookings"]')).toBeTruthy();
    expect(container.querySelector('a[href="https://orbit.thejltgroup.co.uk"]')).toBeTruthy();
    expect(container.querySelector('a[href="/request-amendment"]')).toBeNull();
    expect(container.querySelector('a[href="/flight-requests"]')).toBeNull();
    expect(container.querySelector('a[href="/cancel-booking"]')).toBeNull();
    expect(mock.mutations).toEqual([]);
  });

  it.each([
    { name: "view denied", value: authority({}, { viewBookings: false, manageBookings: true }) },
    { name: "inactive membership", value: authority({ active: false }) },
    { name: "missing membership", value: authority({ membership: null }) },
  ])("mounts no registration or data hooks for staff with $name", async ({ value }) => {
    await render(value);
    expect(container.textContent).toBe("Booking access is not assigned.");
    expect(container.querySelector('a[href="/bookings/new"]')).toBeNull();
    expect(mock.hooks).toEqual([]);
    expect(mock.mutations).toEqual([]);
  });
});
