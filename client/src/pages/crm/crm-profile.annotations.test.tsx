// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock only authentication, transport and toast side-effect boundaries. The CRM,
// Wouter router, Radix Sheet/Dialog, buttons, filters and record sections are real.
const state = vi.hoisted(() => ({
  reads: {} as Record<string, any>,
  errors: [] as string[],
  mutations: [] as { path: string; input: unknown }[],
  refetches: [] as string[],
  user: { id: 9001, name: "Morgan Fictional", role: "super_admin", isActive: true, readOnly: false } as any,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: state.user, loading: false, error: null }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any => new Proxy(() => undefined, {
    get: (_target, property: string) => {
      const path = parts.join(".");
      if (property === "useQuery") return () => ({
        data: state.reads[path], isLoading: false, isFetching: false,
        isError: state.errors.includes(path), error: state.errors.includes(path) ? new Error("Fictional transport error") : null,
        refetch: () => { state.refetches.push(path); return Promise.resolve({ data: state.reads[path] }); },
      });
      if (property === "useMutation") return () => ({
        isPending: false, reset: vi.fn(),
        mutate: (input: unknown) => state.mutations.push({ path, input }),
        mutateAsync: (input: unknown) => { state.mutations.push({ path, input }); return Promise.resolve({}); },
      });
      if (property === "useUtils") return () => proxy(["utils"]);
      if (property === "invalidate") return vi.fn();
      return proxy([...parts, property]);
    },
  });
  return { trpc: proxy() };
});

import AgentCrm, { AgentCrmSheet } from "./AgentCrm";

const profile = {
  uniqueAgentId: "FICTIONAL-051", jltEmail: "avery@example.test", personalEmail: "avery.personal@example.test", businessEmail: null,
  mobile: "07700900051", ukRegion: "North West", bankAccountName: null,
  membershipTier: "First Class", agentStatus: "active", businessName: "Fictional Long-Horizon Travel Planning Studio",
  retailerCode: "DEMO-51", introducedBy: null, dateJoined: "2026-12-01", monthlySub: "149.00", internalNotes: null,
  trainingStage: "Learning", topdogRetailerName: null, topdogRetailerCode: null, orbitEnabled: false, inContract: true,
};
const agent = {
  id: 51, name: "Avery Fictional With A Deliberately Long Profile Name To Exercise Header Wrapping", email: "avery.long.correspondence.address@example.test",
  phone: "07700900051", isActive: true, portalStatus: "active" as const, createdAt: new Date("2026-12-01T12:00:00Z"), tags: ["trailblazer"], crmProfile: profile,
};
function seed() {
  state.reads["crm.agentCrm.list"] = [agent];
  state.reads["crm.agentCrm.listTeams"] = [];
  state.reads["gocardless.adminGetCurrentPaymentIssues"] = [];
  state.reads["crm.agentCrm.get"] = { profile, tags: ["trailblazer"], paymentExempt: false, paymentExemptReason: null, supplierLogins: [], contractData: null };
  state.reads["crm.agentCrm.getOverview"] = {
    contact: { correspondenceKind: "personal", correspondenceEmail: "avery.personal@example.test", mobile: profile.mobile, ukRegion: profile.ukRegion, jltEmail: profile.jltEmail, personalEmail: profile.personalEmail, businessEmail: null },
    membership: { tier: "First Class", monthlySub: "149.00", dateJoined: profile.dateJoined, paymentExempt: false, inContract: true },
    directDebit: { mandate: { status: "active", preferredPaymentDay: 15 }, subscription: { amount: 14900, status: "active", nextChargeDate: "2027-01-15" }, latestPaymentEvent: { eventType: "payment_failed", occurredAt: "2026-12-02T12:00:00Z", amount: 14900, failureDescription: "Fictional historical failed attempt" }, paymentState: { verified: true, account: { outstandingCount: 0, failedAttempts: 1 } } },
    academy: { access: { status: "active" }, latestEnrollment: null }, team: null, engagement: null,
    activity: { bookingCount: 3, lastBooking: { clientName: "Fictional Traveller", createdAt: "2026-12-03T12:00:00Z" }, commissionOutstanding: 250 },
    latestNote: { content: "Fictional relationship context only. Discuss the next training step at the upcoming support call.", authorName: "Morgan Fictional", createdAt: "2026-12-04T12:00:00Z" },
  };
  state.reads["staffCalls.agentHistory"] = { nextCall: null, items: [], nextCursor: null };
  state.reads["crm.agentCrm.getCallSnapshot"] = {
    academy: { counts: { inProgress: 1, completed: 2, awaitingMarking: 0, feedbackPending: 0, feedbackAcknowledged: 1 }, recentAssessments: [] },
    actions: { counts: { awaitingReview: 0, needsRevision: 0, completed: 1, assigned: 1 }, recent: [] },
    engagement: { openCases: [], recent: [] }, notes: [],
  };
  state.reads["crm.agentNotes.list"] = [];
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  state.reads = {}; state.errors = []; state.mutations = []; state.refetches = [];
  state.user = { id: 9001, name: "Morgan Fictional", role: "super_admin", isActive: true, readOnly: false };
  window.history.replaceState(null, "", "/crm/agents");
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network is forbidden in this regression"); }));
  seed();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function render(component: React.ReactNode = <AgentCrm />) { await act(async () => root.render(component)); }
function button(text: string, scope: ParentNode = document): HTMLButtonElement {
  const result = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent?.trim() === text);
  expect(result, `button: ${text}`).toBeTruthy(); return result!;
}
async function click(text: string, scope: ParentNode = document) { await act(async () => button(text, scope).click()); }
async function enter(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function sheet(): HTMLElement {
  const result = document.querySelector<HTMLElement>('[data-slot="sheet-content"][data-state="open"]');
  expect(result).toBeTruthy(); return result!;
}
function expectClosed() { expect(document.querySelector('[data-slot="sheet-content"][data-state="open"]')).toBeNull(); }
async function setPath(path: string) { await act(async () => window.history.pushState(null, "", path)); }
async function chooseFilter(label: string, option: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}:"]`)!;
  expect(trigger).toBeTruthy(); await act(async () => trigger.click());
  await vi.waitFor(() => {
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(`[aria-label="${label} filters"][data-state="open"]`)).toBeTruthy();
  });
  // Radix defers outside-event listeners; let them install before interacting.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const panel = document.querySelector(`[aria-label="${label} filters"][data-state="open"]`)!;
  const optionLabel = Array.from(panel.querySelectorAll("label")).find(item => item.textContent?.trim() === option);
  expect(optionLabel, `${label} option: ${option}`).toBeTruthy();
  const input = optionLabel!.querySelector<HTMLInputElement>("input")!;
  expect(input).toBeTruthy();
  await act(async () => input.click());
  expect(input.checked).toBe(true);
  await act(async () => trigger.click());
  // Flush deferred close autofocus/cleanup before opening the next filter.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await vi.waitFor(() => {
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(`[aria-label="${label} filters"]`)).toBeNull();
    expect(document.querySelector('[data-slot="popover-content"][data-state="open"]')).toBeNull();
  });
}

describe("CRM profile annotated close navigation", () => {
  it("puts a labelled, keyboard-focusable exit first in the sticky non-shrinking header without replacing record actions or financial context", async () => {
    const onClose = vi.fn(); const onRefresh = vi.fn();
    await render(<AgentCrmSheet agent={agent} open onClose={onClose} onRefresh={onRefresh} />);
    const control = button("Back to agents", sheet());
    const header = control.parentElement!;
    expect(header.classList.contains("sticky")).toBe(true);
    expect(header.classList.contains("top-0")).toBe(true);
    expect(header.classList.contains("shrink-0")).toBe(true);
    expect(header.classList.contains("pr-14")).toBe(true);
    expect(header.firstElementChild).toBe(control);
    expect(control.type).toBe("button"); expect(control.disabled).toBe(false);
    expect(control.classList.contains("max-w-full")).toBe(true);
    expect(control.classList.contains("whitespace-normal")).toBe(true);
    expect(control.classList.contains("min-h-11")).toBe(true);
    await act(async () => control.focus()); expect(document.activeElement).toBe(control);
    expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(agent.name);
    expect(button("Close", sheet())).toBeTruthy(); // The original shared icon remains available.
    expect(button("Merge duplicate", sheet())).toBeTruthy();
    expect(button("Delete CRM Record", sheet())).toBeTruthy();
    expect(sheet().querySelectorAll('[aria-label="Agent record sections"] button')).toHaveLength(6);
    expect(sheet().textContent).toContain("£149.00 / month");
    expect(sheet().textContent).toContain("payment failed");
    expect(sheet().textContent).toContain("No unpaid membership instalments remain in the reconciled ledger.");
    expect(sheet().textContent).toContain("Historical failure events are preserved");
    expect(sheet().textContent).toContain("In Contract — commission hold");
    expect(sheet().textContent).toContain("3 bookings");
    await click("Back to agents", sheet());
    expect(onClose).toHaveBeenCalledTimes(1); expect(onRefresh).not.toHaveBeenCalled();
    expect(state.mutations).toEqual([]); expect(state.refetches).toEqual([]);
  });

  it("returns to the same filtered directory page and permits opening another selected record", async () => {
    const rows = Array.from({ length: 105 }, (_unused, index) => ({ ...agent, id: index + 1, name: `Fictional Filter Agent ${String(index + 1).padStart(3, "0")}` }));
    state.reads["crm.agentCrm.list"] = rows.concat([{ ...agent, id: 200, name: "Other Fictional Agent", tags: [], crmProfile: { ...profile, membershipTier: "Business Class", agentStatus: "paused" } }]);
    await render();
    const input = host.querySelector<HTMLInputElement>('[aria-label="Search agents"]')!;
    await enter(input, "Fictional Filter");
    await chooseFilter("Membership", "First Class"); await chooseFilter("Status", "Active");
    const trailblazers = Array.from(host.querySelectorAll("label")).find(item => item.textContent?.includes("Trailblazers only"))!.querySelector<HTMLInputElement>("input")!;
    await act(async () => trailblazers.click()); await click("Next page", host);
    const beforeRows = host.querySelector("tbody")!.textContent;
    expect(host.textContent).toContain("Page 2 of 3"); expect(host.textContent).toContain("105 of 106 agents match");
    await click("View", host.querySelector("tbody tr")!);
    expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(rows[50].name);
    await click("Back to agents", sheet()); expectClosed();
    expect(input.value).toBe("Fictional Filter"); expect(trailblazers.checked).toBe(true);
    expect(host.querySelector('[aria-label="Membership: First Class"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="Status: Active"]')).toBeTruthy();
    expect(host.textContent).toContain("Page 2 of 3"); expect(host.querySelector("tbody")!.textContent).toBe(beforeRows);
    await click("View", host.querySelectorAll("tbody tr")[1]);
    expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(rows[51].name);
    await click("Back to agents", sheet()); expectClosed();
    expect(window.location.pathname).toBe("/crm/agents"); expect(window.location.search).toBe("");
    expect(state.mutations).toEqual([]); expect(state.refetches).toEqual([]);
  });

  it("removes only exact agent parameters with replace navigation, retaining encoded unrelated values and avoiding refresh-driven reopening", async () => {
    await setPath("/crm/agents?agent=51&agent=99&tab=notes&agentId=444&Agent=KEEP&source=staff&source=second&filter=a%2526b#directory");
    await render();
    expect(sheet().querySelector('[aria-current="page"]')!.textContent).toContain("Relationship");
    const replace = vi.spyOn(window.history, "replaceState"); const push = vi.spyOn(window.history, "pushState");
    await click("Back to agents", sheet()); expectClosed();
    const params = new URLSearchParams(window.location.search);
    expect(params.has("agent")).toBe(false); expect(params.get("agentId")).toBe("444"); expect(params.get("Agent")).toBe("KEEP");
    expect(params.get("tab")).toBe("notes"); expect(params.getAll("source")).toEqual(["staff", "second"]);
    expect(params.get("filter")).toBe("a%26b"); expect(window.location.hash).toBe("#directory");
    expect(window.location.pathname).toBe("/crm/agents"); expect(replace).toHaveBeenCalledTimes(1); expect(push).not.toHaveBeenCalled();
    state.reads["crm.agentCrm.list"] = [{ ...agent }]; await render(); expectClosed();
    await setPath("/crm/agents?agent=51&tab=notes&source=staff");
    expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(agent.name);
    await click("Back to agents", sheet()); expectClosed();
    expect(state.mutations).toEqual([]); expect(state.refetches).toEqual([]);
  });

  it("does not navigate at all when only similarly named agentId parameters exist", async () => {
    await setPath("/crm/agents?agentId=51&source=staff#directory"); await render(); expectClosed();
    await click("View", host); sheet();
    const original = window.location.href; const replace = vi.spyOn(window.history, "replaceState");
    await click("Back to agents", sheet()); expectClosed();
    expect(window.location.href).toBe(original); expect(replace).not.toHaveBeenCalled(); expect(state.mutations).toEqual([]);
  });

  it.each(["icon", "Escape"])("routes the existing %s dismissal through the same deep-link cleanup", async (method) => {
    await setPath("/crm/agents?agent=51&source=staff"); await render();
    if (method === "icon") await click("Close", sheet());
    else await act(async () => sheet().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expectClosed(); expect(new URLSearchParams(window.location.search).get("source")).toBe("staff");
    expect(new URLSearchParams(window.location.search).has("agent")).toBe(false);
    state.reads["crm.agentCrm.list"] = [{ ...agent }]; await render(); expectClosed(); expect(state.mutations).toEqual([]);
  });

  it("keeps the selected profile open while merging and retains delete confirmation without invoking a mutation", async () => {
    const onClose = vi.fn();
    await render(<AgentCrmSheet agent={agent} open onClose={onClose} onRefresh={vi.fn()} />);
    await click("Merge duplicate", sheet());
    const merge = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]')).find(item => item.textContent?.includes("Merge duplicate agent"))!;
    expect(merge).toBeTruthy(); expect(merge.textContent).toContain(`${agent.name} (#51)`);
    expect(button("Back to agents", sheet()).disabled).toBe(true);
    await click("Back to agents", sheet()); expect(onClose).not.toHaveBeenCalled();
    await click("Cancel", merge); expect(button("Back to agents", sheet()).disabled).toBe(false);
    await click("Delete CRM Record", sheet());
    const deletion = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]')).find(item => item.textContent?.includes("Delete Permanently"))!;
    expect(deletion.textContent).toContain("This action cannot be undone."); expect(deletion.textContent).toContain(agent.name);
    await click("Cancel", deletion); expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(agent.name);
    expect(onClose).not.toHaveBeenCalled(); expect(state.mutations).toEqual([]);
  });

  it.each(["admin", "agent"])("does not change %s record-action permissions and always allows returning to agents", async (role) => {
    state.user = { ...state.user, role };
    await setPath("/crm/agents?agent=51&tab=profile"); await render();
    expect(sheet().querySelector('[aria-current="page"]')!.textContent).toContain("Record & history");
    const texts = Array.from(sheet().querySelectorAll("button")).map(item => item.textContent?.trim());
    expect(texts.includes("Merge duplicate")).toBe(false);
    expect(texts.includes("Delete CRM Record")).toBe(role === "admin");
    await click("Back to agents", sheet()); expectClosed(); expect(state.mutations).toEqual([]);
  });

  it("keeps the labelled exit available when the detail query fails and the list profile is used", async () => {
    state.errors = ["crm.agentCrm.get"]; delete state.reads["crm.agentCrm.get"];
    await setPath("/crm/agents?agent=51&source=staff"); await render();
    expect(sheet().textContent).toContain("Could not load full profile data — showing cached data.");
    expect(sheet().querySelector('[data-slot="sheet-title"]')!.textContent).toBe(agent.name);
    await click("Back to agents", sheet()); expectClosed(); expect(state.refetches).toEqual([]); expect(state.mutations).toEqual([]);
  });
});
