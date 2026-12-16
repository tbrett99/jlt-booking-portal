// @vitest-environment happy-dom
import * as React from "react";
import { act, useCallback, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePortalNavigationDrawer } from "./usePortalNavigationDrawer";

const state = vi.hoisted(() => ({ role: "agent", readOnly: true, mutate: vi.fn(), logout: vi.fn() }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 47, name: "Example agent", role: state.role, readOnly: state.readOnly }, logout: state.logout }) }));
vi.mock("@/contexts/ViewModeContext", () => ({ useViewMode: () => ({ isAgentView: false, setViewMode: vi.fn() }) }));
vi.mock("@/components/GlobalSearch", () => ({ default: () => null }));
vi.mock("@/components/TermsSigningBanner", () => ({ TermsSigningBanner: () => null }));
vi.mock("@/components/portal-redesign/AgentMomentumIndicator", () => ({ AgentMomentumIndicator: () => null }));
vi.mock("@/pages/staff/StaffWorkspace", () => ({ useStaffAccess: () => ({ access: { instructor: false, engagement: false } }) }));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, { get: (_target, key: string) => {
    if (key === "useMutation") return () => ({ mutate: state.mutate, mutateAsync: state.mutate, isPending: false });
    if (key === "useQuery") return () => ({ data: path === "notes.myUnansweredThreads" || path === "notifications.myNotifications" ? [] : path === "notifications.unreadCount" ? 2 : undefined, refetch: vi.fn() });
    return node(path ? `${path}.${key}` : key);
  } });
  return { trpc: node() };
});
import PortalLayout from "@/components/PortalLayout";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";

let root: Root;
let container: HTMLDivElement;
let desktop: boolean;
let mediaListeners: Set<() => void>;
function Harness({ priorInert = false }: { priorInert?: boolean }) {
  const [open, setOpen] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  usePortalNavigationDrawer({ open, onClose: close, sidebarRef, contentRef, openerRef, closeButtonRef });
  return <><aside ref={sidebarRef} tabIndex={-1}>
    <button ref={closeButtonRef} onClick={close}>Close navigation</button>
    <a href="#example">First route</a><button disabled>Disabled</button>
    <button style={{ display: "none" }}>Hidden</button><button onClick={close}>Last route</button>
  </aside><div ref={contentRef} inert={priorInert || undefined}>
    <button ref={openerRef} onClick={() => setOpen(true)}>Open navigation</button><button>Outside</button>
  </div></>;
}

beforeEach(() => {
  vi.clearAllMocks(); vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("External fetch forbidden"); }));
  desktop = false; mediaListeners = new Set();
  vi.stubGlobal("matchMedia", () => ({ get matches() { return desktop; }, addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener), removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener) }));
  window.localStorage.clear(); window.sessionStorage.clear(); document.body.style.overflow = "auto";
  state.role = "agent"; state.readOnly = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(mediaListeners.size).toBe(0); expect(state.mutate).not.toHaveBeenCalled(); expect(state.logout).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  document.body.style.overflow = ""; vi.unstubAllGlobals();
});
async function mount(node: React.ReactNode = <Harness />) { await act(async () => root.render(node)); }
function button(text: string) { return Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent === text)!; }
async function click(node: HTMLElement) { await act(async () => node.click()); }
async function key(value: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key: value, shiftKey, bubbles: true, cancelable: true });
  await act(async () => document.dispatchEvent(event)); return event;
}
async function resize(value: boolean) { await act(async () => { desktop = value; mediaListeners.forEach(listener => listener()); window.dispatchEvent(new Event("resize")); }); }

describe("actual shared phone drawer hook", () => {
  it("makes closed phone navigation inert and removes inertness at desktop", async () => {
    await mount(); const sidebar = container.querySelector("aside")!;
    expect(sidebar.hasAttribute("inert")).toBe(true); expect(sidebar.getAttribute("aria-hidden")).toBe("true");
    await resize(true); expect(sidebar.hasAttribute("inert")).toBe(false); expect(sidebar.hasAttribute("aria-hidden")).toBe(false);
    await resize(false); expect(sidebar.hasAttribute("inert")).toBe(true);
  });
  it("focuses the labelled close control, inerts content and locks scrolling only when open", async () => {
    await mount(); await click(button("Open navigation"));
    expect(document.activeElement).toBe(button("Close navigation")); expect(container.querySelector("aside")!.hasAttribute("inert")).toBe(false);
    expect(button("Open navigation").parentElement!.hasAttribute("inert")).toBe(true); expect(document.body.style.overflow).toBe("hidden");
  });
  it("wraps forward and backward Tab and excludes hidden or disabled controls", async () => {
    await mount(); await click(button("Open navigation")); button("Last route").focus();
    expect((await key("Tab")).defaultPrevented).toBe(true); expect(document.activeElement).toBe(button("Close navigation"));
    expect((await key("Tab", true)).defaultPrevented).toBe(true); expect(document.activeElement).toBe(button("Last route"));
  });
  it("redirects programmatic focus outside the open drawer", async () => {
    await mount(); await click(button("Open navigation")); button("Outside").focus();
    expect(document.activeElement).toBe(button("Close navigation"));
  });
  it("closes on Escape and restores focus, scroll style and closed-sidebar inertness", async () => {
    await mount(); await click(button("Open navigation")); expect((await key("Escape")).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button("Open navigation")); expect(document.body.style.overflow).toBe("auto");
    expect(button("Open navigation").parentElement!.hasAttribute("inert")).toBe(false); expect(container.querySelector("aside")!.hasAttribute("inert")).toBe(true);
  });
  it("closes on a desktop transition, restores scrolling and leaves desktop navigation usable", async () => {
    await mount(); await click(button("Open navigation")); await resize(true);
    expect(document.body.style.overflow).toBe("auto"); expect(container.querySelector("aside")!.hasAttribute("inert")).toBe(false);
    await resize(false); expect(container.querySelector("aside")!.hasAttribute("inert")).toBe(true);
  });
  it("preserves pre-existing content inertness and restores overflow on unmount", async () => {
    await mount(<Harness priorInert />); await click(button("Open navigation")); await click(button("Close navigation"));
    expect(button("Open navigation").parentElement!.hasAttribute("inert")).toBe(true);
    await click(button("Open navigation")); await mount(null); expect(document.body.style.overflow).toBe("auto"); expect(mediaListeners.size).toBe(0);
  });
});

describe("restored shell drawer integration", () => {
  const page = () => <PortalLayout><p>Retained page content</p></PortalLayout>;
  it("keeps phone labels independent from desktop collapse and preserves existing storage keys", async () => {
    window.localStorage.setItem("jlt-sidebar:47:agent:my-bookings", "closed"); await mount(page());
    const sidebar = container.querySelector("aside")!; expect(sidebar.classList.contains("w-14")).toBe(true);
    const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open navigation"]')!;
    expect(open.getAttribute("aria-controls")).toBe("portal-sidebar"); await click(open);
    expect(sidebar.classList.contains("w-56")).toBe(true); expect(sidebar.textContent).toContain("My Support Calls");
    const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close navigation"]')!; expect(document.activeElement).toBe(close);
    await click(close); expect(sidebar.classList.contains("w-14")).toBe(true);
    expect(window.localStorage.getItem("jlt-sidebar:47:agent:my-bookings")).toBe("closed");
  });
  it("raises header only for notifications and opening navigation closes them", async () => {
    await mount(page()); const header = container.querySelector("header")!;
    expect(header.classList.contains("z-10")).toBe(true); await click(container.querySelector<HTMLButtonElement>('button[aria-label="Notifications"]')!);
    expect(header.classList.contains("z-50")).toBe(true); expect(container.querySelector(".z-40")).toBeTruthy();
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Open navigation"]')!);
    expect(header.classList.contains("z-10")).toBe(true); expect(container.querySelector(".z-40")).toBeNull();
    expect(container.querySelector("aside")!.classList.contains("z-30")).toBe(true); expect(container.querySelector(".z-20")).toBeTruthy();
  });
  it("keeps the restricted business-staff authority and observers separate while restoring full phone labels", async () => {
    await mount(<BusinessStaffPortalProvider authority={{ managed: true, active: true, owner: { name: "Business owner" }, membership: { permissions: DEFAULT_BUSINESS_STAFF_PERMISSIONS } } as any}>{page()}</BusinessStaffPortalProvider>);
    const sidebar = container.querySelector("aside")!; await click(sidebar.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')!);
    expect(sidebar.classList.contains("w-14")).toBe(true); await click(container.querySelector<HTMLButtonElement>('button[aria-label="Open navigation"]')!);
    expect(sidebar.classList.contains("w-56")).toBe(true); expect(sidebar.textContent).toContain("My Bookings"); expect(document.activeElement?.getAttribute("aria-label")).toBe("Close navigation");
    expect(container.querySelector('[data-business-staff-portal]')).toBeTruthy(); expect(container.querySelector('button[aria-label="Notifications"]')).toBeNull();
    expect(container.querySelector(".portal-momentum")).toBeNull(); await key("Escape"); expect(sidebar.classList.contains("w-14")).toBe(true);
  });
});
