// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCrmMembership, currentCrmMembership, currentCrmStatus, matchesCrmListFilters } from "@shared/crm-list-filters";

const mock = vi.hoisted(() => ({
  user: { id: 901, role: "admin", readOnly: false, isActive: true } as any,
  detail: undefined as any,
  detailLoading: true,
  detailError: false,
  agents: [] as any[],
  teams: [] as any[],
  listLoading: false,
  listError: false,
  teamsError: false,
  mutations: [] as string[],
  refetch: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: mock.user }) }));
vi.mock("wouter", () => ({ useSearch: () => "", useLocation: () => ["/crm/agents", vi.fn()], Link: ({ children, href }: any) => React.createElement("a", { href }, children) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any => new Proxy(() => undefined, {
    get: (_target, property: string) => {
      const path = parts.join(".");
      if (property === "useQuery") return () => {
        if (path === "crm.agentCrm.list") return { data: mock.agents, isLoading: mock.listLoading, isError: mock.listError, isFetching: false, refetch: mock.refetch };
        if (path === "crm.agentCrm.listTeams") return { data: mock.teams, isLoading: false, isError: mock.teamsError, refetch: mock.refetch };
        if (path === "crm.agentCrm.get") return { data: mock.detail, isLoading: mock.detailLoading, isError: mock.detailError, refetch: vi.fn() };
        return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
      };
      if (property === "useMutation") return () => ({ isPending: false, mutate: () => { mock.mutations.push(path); } });
      if (property === "useUtils") return () => proxy(["utils"]);
      if (property === "invalidate") return vi.fn();
      return proxy([...parts, property]);
    },
  });
  return { trpc: proxy() };
});

import AgentCrm, { AgentCrmSheet, TagsTab } from "./AgentCrm";
import { canManageTrailblazer, hasTrailblazerTag, loadedCrmTags } from "./TrailblazerPresentation";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

let container: HTMLDivElement;
let root: Root;
function agent(id: number, name: string, tier: string | null = "First Class", status: string | null = "active", extra: Record<string, any> = {}) {
  return { id, name, email: `agent-${id}@example.test`, phone: null, isActive: true, portalStatus: "active", createdAt: new Date("2026-01-01T12:00:00Z"), tags: [], crmProfile: { membershipTier: tier, agentStatus: status, uniqueAgentId: `TEST-${id}`, jltEmail: null, businessName: null, ukRegion: null }, ...extra };
}
async function render() { await act(async () => root.render(React.createElement(AgentCrm))); }
async function clickButton(prefix: string, scope: ParentNode = container) {
  const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim() ?? "").startsWith(prefix));
  expect(button, prefix).toBeTruthy();
  await act(async () => button!.click());
  // Radix restores focus on a deferred timer; settle it before opening the next popover.
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
}
async function toggleGroup(label: string) { await clickButton(`${label}:`); }
async function check(label: string) {
  const option = [...document.querySelectorAll<HTMLLabelElement>('[data-slot="popover-content"] label')].find(item => item.textContent?.trim() === label);
  expect(option, label).toBeTruthy();
  await act(async () => option!.querySelector<HTMLInputElement>("input")!.click());
}
async function inputSearch(value: string) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search agents"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function names() {
  return [...container.querySelectorAll("tbody tr")].map(row => row.querySelector("td .font-medium")?.textContent).filter(Boolean);
}
function count() { return container.querySelector('[role="status"]')?.textContent; }

beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.user = { id: 901, role: "admin", readOnly: false, isActive: true };
  mock.detail = undefined;
  mock.detailLoading = true;
  mock.detailError = false;
  mock.agents = [];
  mock.teams = [];
  mock.listLoading = false;
  mock.listError = false;
  mock.teamsError = false;
  mock.mutations = [];
  mock.refetch.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.mutations).toEqual([]);
});

describe("rendered CRM multi-select filters", () => {
  it("matches (First Class OR First Class Duo) AND Active, excluding all other lifecycle statuses", async () => {
    mock.agents = [agent(1, "Solo"), agent(2, "Duo", "first_class_duo"), agent(3, "Cancelled solo", "First Class", "cancelled"), agent(4, "Cancelled duo", "First Class Duo", "cancelled"), agent(5, "Paused", "First Class", "paused"), agent(6, "Suspended", "First Class Duo", "suspended"), agent(7, "In notice", "First Class", "in_notice"), agent(8, "Business", "business_class"), agent(9, "Trio", "First Class Trio")];
    const original = structuredClone(mock.agents);
    await render();
    await toggleGroup("Membership");
    await check("First Class");
    await check("First Class Duo");
    expect(document.querySelectorAll('[data-slot="popover-content"] input:checked')).toHaveLength(2);
    await toggleGroup("Membership");
    await toggleGroup("Status");
    await check("Active");
    await toggleGroup("Status");
    expect(names()).toEqual(["Solo", "Duo"]);
    expect(count()).toBe("2 of 9 agents match · Showing 1–2");
    expect(container.textContent).toContain("Membership: (First Class OR First Class Duo) AND Status: (Active)");
    expect(container.querySelector('[aria-label="Membership: First Class OR First Class Duo"]')).toBeTruthy();
    expect(mock.agents).toEqual(original);
  });

  it("ORs multiple statuses, and clears a group without clearing membership or search", async () => {
    mock.agents = [agent(1, "Match active"), agent(2, "Match paused", "First Class", "paused"), agent(3, "Match notice", "First Class", "in_notice"), agent(4, "Other active"), agent(5, "Match business", "Business Class")];
    await render();
    await inputSearch("Match");
    await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
    await toggleGroup("Status"); await check("Active"); await check("Paused"); await toggleGroup("Status");
    expect(names()).toEqual(["Match active", "Match paused"]);
    await toggleGroup("Status"); await clickButton("Clear status", document.body); await toggleGroup("Status");
    expect(names()).toEqual(["Match active", "Match paused", "Match notice"]);
    await clickButton("Clear filters");
    expect(names()).toHaveLength(5);
    expect(container.querySelector<HTMLInputElement>('[aria-label="Search agents"]')!.value).toBe("");
    expect(container.querySelector('[aria-label="Membership: All"]')).toBeTruthy();
  });

  it("keeps unknown and missing-profile records visible by default and explicitly filterable", async () => {
    mock.agents = [agent(1, "Unknown", "First Class VIP"), agent(2, "Missing profile", null, null, { crmProfile: null, portalStatus: "onboarding" }), agent(3, "Missing cancelled", null, null, { crmProfile: null, portalStatus: "cancelled" }), agent(4, "Unset", "  "), agent(5, "Charter", "charter")];
    await render();
    expect(names()).toHaveLength(5);
    expect(container.textContent).toContain("First Class VIP");
    await toggleGroup("Membership"); await check("Other / unknown"); await toggleGroup("Membership");
    expect(names()).toEqual(["Unknown"]);
    await toggleGroup("Membership"); await check("Not set"); await toggleGroup("Membership");
    expect(names()).toEqual(["Unknown", "Missing profile", "Missing cancelled", "Unset"]);
    await toggleGroup("Status"); await check("Active"); await toggleGroup("Status");
    expect(names()).toEqual(["Unknown", "Missing profile", "Unset"]);
    await clickButton("Clear filters");
    expect(names()).toHaveLength(5);
  });

  it("uses a linked team only for an unset CRM membership and never infers from signed history", async () => {
    mock.teams = [{ id: 20, membershipTier: "First Class Duo" }, { id: 21, membershipTier: null }];
    mock.agents = [agent(1, "Current team", null, "active", { crmProfile: { membershipTier: null, agentStatus: "active", teamId: 20 }, joinSession: { membershipTier: "business_class", membershipType: "solo" } }), agent(2, "Current solo", "first_class", "active", { joinSession: { membershipTier: "first_class", membershipType: "duo" } }), agent(3, "Historic only", null, null, { crmProfile: null, joinSession: { membershipTier: "first_class", membershipType: "duo" } }), agent(4, "CRM fallback", "First Class Duo", "active", { crmProfile: { membershipTier: "First Class Duo", agentStatus: "active", teamId: 21 } })];
    await render();
    await toggleGroup("Membership"); await check("First Class Duo"); await toggleGroup("Membership");
    expect(names()).toEqual(["Current team", "CRM fallback"]);
    expect(container.querySelector('[title="Current linked team membership"]')?.textContent).toBe("First Class Duo");
  });

  it("shows a saved First Class upgrade despite a stale Business Duo team and filters by that same saved value", async () => {
    mock.teams = [{ id: 20, membershipTier: "Business Duo" }];
    mock.agents = [agent(1, "Upgraded agent", "First Class", "active", { crmProfile: { membershipTier: "First Class", agentStatus: "active", teamId: 20 } })];
    const original = structuredClone({ agents: mock.agents, teams: mock.teams });
    await render();
    expect(container.querySelector('tbody [title="Saved CRM membership"]')?.textContent).toBe("First Class");
    expect(container.querySelector('tbody [title="Current linked team membership"]')).toBeNull();
    await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
    expect(names()).toEqual(["Upgraded agent"]);
    await toggleGroup("Membership"); await check("First Class"); await check("Business Duo"); await toggleGroup("Membership");
    expect(names()).toEqual([]);
    expect({ agents: mock.agents, teams: mock.teams }).toEqual(original);
  });

  it("exports the saved membership rather than the stale team membership, including after an upgrade rerender", async () => {
    mock.teams = [{ id: 20, membershipTier: "Business Duo" }];
    mock.agents = [agent(1, "CSV upgrade", "Business Duo", "active", { crmProfile: { membershipTier: "Business Duo", agentStatus: "active", teamId: 20, monthlySub: "127" } })];
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic-crm-upgrade");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    try {
      await render();
      expect(container.querySelector('tbody [title="Saved CRM membership"]')?.textContent).toBe("Business Duo");
      mock.agents = mock.agents.map(item => ({ ...item, crmProfile: { ...item.crmProfile, membershipTier: "First Class" } }));
      await render();
      await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
      expect(names()).toEqual(["CSV upgrade"]);
      await clickButton("Export CSV (1)");
      const csv = await (createUrl.mock.calls[0][0] as Blob).text();
      expect(csv).toContain('"First Class","active"');
      expect(csv).not.toContain('"Business Duo"');
      expect(csv).toContain('"127"');
      expect(mock.agents[0].crmProfile.monthlySub).toBe("127");
      expect(mock.teams[0].membershipTier).toBe("Business Duo");
    } finally {
      createUrl.mockRestore(); revokeUrl.mockRestore(); anchorClick.mockRestore();
    }
  });

  it("resets pagination for membership, status, search and clear, preserving original list order", async () => {
    mock.agents = Array.from({ length: 102 }, (_, index) => agent(index + 1, `Synthetic ${index + 1}`, "First Class", index === 0 ? "paused" : "active"));
    await render();
    expect(names()).toHaveLength(50);
    await clickButton("Next page");
    expect(names()[0]).toBe("Synthetic 51");
    await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
    expect(names()[0]).toBe("Synthetic 1");
    await clickButton("Next page");
    await toggleGroup("Status"); await check("Active"); await toggleGroup("Status");
    expect(names()[0]).toBe("Synthetic 2");
    await clickButton("Next page");
    await inputSearch("Synthetic");
    expect(names()[0]).toBe("Synthetic 2");
    await clickButton("Next page");
    await clickButton("Clear filters");
    expect(names()[0]).toBe("Synthetic 1");
    expect(container.textContent).toContain("Export CSV (102)");
  });

  it("returns from the actual record sheet with filter, search and page state intact", async () => {
    mock.agents = Array.from({ length: 70 }, (_, index) => agent(index + 1, `Return ${index + 1}`));
    await render();
    await inputSearch("Return");
    await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
    await clickButton("Next page");
    const before = names();
    await clickButton("View", container.querySelector("tbody")!);
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeTruthy();
    await clickButton("Close", document.querySelector('[data-slot="sheet-content"]')!);
    expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
    expect(names()).toEqual(before);
    expect(container.textContent).toContain("Page 2 of 2");
    expect(container.querySelector('[aria-label="Membership: First Class"]')).toBeTruthy();
    expect(container.querySelector<HTMLInputElement>('[aria-label="Search agents"]')!.value).toBe("Return");
  });

  it("exposes labeled native checkboxes and dismisses the real popover with Escape", async () => {
    mock.agents = [agent(1, "Keyboard record")];
    await render();
    await toggleGroup("Membership");
    const group = document.querySelector<HTMLFieldSetElement>('[data-slot="popover-content"] fieldset')!;
    expect(group.querySelector("legend")?.textContent).toBe("Membership");
    expect(group.getAttribute("aria-describedby")).toBeTruthy();
    const checkbox = group.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox.focus());
    expect(document.activeElement).toBe(checkbox);
    await act(async () => checkbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();
    expect(names()).toEqual(["Keyboard record"]);
  });

  it("exports every filtered row, not just the visible page, with effective current membership/status", async () => {
    mock.agents = Array.from({ length: 63 }, (_, index) => agent(index + 1, `CSV ${index + 1}`, "first_class", index === 0 ? "cancelled" : "active"));
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic-crm-export");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    try {
      await render();
      await toggleGroup("Membership"); await check("First Class"); await toggleGroup("Membership");
      await toggleGroup("Status"); await check("Active"); await toggleGroup("Status");
      expect(names()).toHaveLength(50);
      await clickButton("Export CSV (62)");
      const csv = await (createUrl.mock.calls[0][0] as Blob).text();
      expect(csv.split("\n")).toHaveLength(63); // Header plus all 62 matches.
      expect(csv).toContain('"CSV 63"');
      expect(csv).not.toContain('"CSV 1"');
      expect(csv).toContain('"First Class","active"');
      expect(anchorClick.mock.instances[0].download).toMatch(/^agents-first-class-active-/);
      expect(revokeUrl).toHaveBeenCalledWith("blob:synthetic-crm-export");
    } finally {
      createUrl.mockRestore(); revokeUrl.mockRestore(); anchorClick.mockRestore();
    }
  });

  it("preserves loading, error/retry and empty states while filtering", async () => {
    mock.listLoading = true;
    await render();
    expect(container.textContent).toContain("Loading registered agents…");
    expect(container.textContent).not.toContain("No agents found");
    mock.listLoading = false; mock.listError = true;
    await render();
    expect(container.textContent).toContain("The CRM list could not be loaded.");
    expect(container.textContent).not.toContain("No agents found");
    await clickButton("Retry CRM list"); expect(mock.refetch).toHaveBeenCalledOnce();
    mock.listError = false; await render();
    expect(container.textContent).toContain("No agents found");
    expect(count()).toBe("0 of 0 agents match · Showing 0–0");
  });

  it("discloses unavailable team data and offers retry without hiding historic rows", async () => {
    mock.agents = [agent(1, "CRM-only historical", "First Class Duo", "cancelled")];
    mock.teamsError = true;
    await render();
    expect(names()).toEqual(["CRM-only historical"]);
    expect(container.textContent).toContain("Team memberships unavailable; using saved CRM memberships.");
    await clickButton("Retry team memberships");
    expect(mock.refetch).toHaveBeenCalledOnce();
  });
});

describe("CRM-only exact canonical filtering", () => {
  it("normalizes only known exact variants, not substrings or signed membership types", () => {
    for (const value of ["First Class", "FIRST_CLASS", " first-class "]) expect(canonicalCrmMembership(value)).toBe("first_class");
    expect(canonicalCrmMembership("First Class Duo")).toBe("first_class_duo");
    expect(canonicalCrmMembership("first_class_trio")).toBe("first_class_trio");
    expect(canonicalCrmMembership("Business Class Duo")).toBe("business_duo");
    expect(canonicalCrmMembership("business_class_trio")).toBe("business_trio");
    expect(canonicalCrmMembership("First Class VIP")).toBe("unknown");
    expect(canonicalCrmMembership(null)).toBe("unset");
    expect(currentCrmMembership({ crmProfile: null })).toEqual({ value: "unset", label: "Not set", source: "crm" });
  });

  it("respects CRM status over portal access, but never defaults a cancelled missing-profile portal to active", () => {
    expect(currentCrmStatus({ crmProfile: { agentStatus: "cancelled" }, portalStatus: "active" })).toBe("cancelled");
    expect(currentCrmStatus({ crmProfile: { agentStatus: "active" }, portalStatus: "cancelled" })).toBe("active");
    expect(currentCrmStatus({ crmProfile: null, portalStatus: "cancelled" })).toBe("cancelled");
    expect(currentCrmStatus({ crmProfile: null, portalStatus: "onboarding" })).toBe("active");
    expect(currentCrmStatus({ crmProfile: { agentStatus: "unexpected" } })).toBe("unknown");
    expect(matchesCrmListFilters({ crmProfile: null, portalStatus: "cancelled" }, { search: "", memberships: [], statuses: ["active"] })).toBe(false);
  });
});


describe("approved Trailblazer CRM recognition", () => {
  it("recognizes only the canonical tag without mutating or reordering loaded tags", () => {
    const tags = ["vip", "trailblazer", "agent"];
    expect(hasTrailblazerTag(tags)).toBe(true);
    expect(hasTrailblazerTag(["Trailblazer", "trailblazer award", "not-trailblazer"])).toBe(false);
    expect(hasTrailblazerTag(undefined)).toBe(false);
    expect(tags).toEqual(["vip", "trailblazer", "agent"]);
  });

  it("lets successful detailed empty tags win stale list tags, but does not invent successful failed reads", () => {
    const list = ["trailblazer"];
    expect(loadedCrmTags(list, [], true)).toEqual([]);
    expect(loadedCrmTags(list, ["vip"], true)).toEqual(["vip"]);
    expect(loadedCrmTags(list, undefined, false)).toBe(list);
    expect(loadedCrmTags(list, [], false)).toBe(list);
  });

  it("limits the new recognition controls to writable active admin authority", () => {
    for (const role of ["admin", "super_admin"]) expect(canManageTrailblazer({ role, readOnly: false, isActive: true })).toBe(true);
    for (const role of ["agent", "business_staff", "staff", "unknown"]) expect(canManageTrailblazer({ role })).toBe(false);
    expect(canManageTrailblazer({ role: "super_admin", readOnly: true })).toBe(false);
    expect(canManageTrailblazer({ role: "admin", isActive: false })).toBe(false);
    expect(canManageTrailblazer(null)).toBe(false);
  });

  it("renders a badge even beyond the three ordinary tags and filters only loaded canonical rows", async () => {
    mock.agents = [agent(1, "Recognized", "First Class", "active", { tags: ["vip", "agent", "new", "trailblazer"] }), agent(2, "Not recognized"), agent(3, "Wrong case", "First Class", "active", { tags: ["Trailblazer"] })];
    const saved = structuredClone(mock.agents);
    await render();
    expect(container.querySelector('tbody tr')!.textContent).toContain("Trailblazer");
    const checkbox = [...container.querySelectorAll('label')].find(label => label.textContent?.includes("Trailblazers only"))!.querySelector('input')!;
    await act(async () => checkbox.click());
    expect(names()).toEqual(["Recognized"]);
    expect(count()).toBe("1 of 3 agents match · Showing 1–1");
    await clickButton("Clear filters");
    expect(names()).toHaveLength(3);
    expect(mock.agents).toEqual(saved);
    expect(container.querySelector('.portal-page')).toBeTruthy();
    expect(container.querySelector('table')!.closest('.portal-table-scroll')).toBeTruthy();
  });

  it("omits the new filter for read-only and prohibited roles and disables it on failed list reads", async () => {
    mock.agents = [agent(1, "Recognized", "First Class", "active", { tags: ["trailblazer"] })];
    for (const user of [{ role: "super_admin", readOnly: true }, { role: "agent" }, { role: "staff" }]) {
      mock.user = user; await render();
      expect(container.textContent).not.toContain("Trailblazers only");
      expect(names()).toEqual(["Recognized"]);
    }
    mock.user = { role: "admin", readOnly: false };
    mock.listError = true; await render();
    const checkbox = [...container.querySelectorAll('label')].find(label => label.textContent?.includes("Trailblazers only"))!.querySelector('input')!;
    expect(checkbox.disabled).toBe(true);
    expect(container.textContent).toContain("The CRM list could not be loaded.");
  });

  it("refreshes actual sheet recognition from detailed tags, including successful empty removal", async () => {
    const record = agent(1, "Sheet agent", "First Class", "active", { tags: ["trailblazer"] });
    mock.detailLoading = false; mock.detail = { tags: ["trailblazer"] };
    const sheet = () => root.render(React.createElement(AgentCrmSheet, { agent: record, open: true, onClose: vi.fn(), onRefresh: vi.fn() }));
    await act(async () => sheet());
    expect(document.querySelector('[data-slot="sheet-content"]')!.textContent).toContain("Trailblazer");
    mock.detail = { tags: [] }; await act(async () => sheet());
    expect(document.querySelector('[data-slot="sheet-content"]')!.textContent).not.toContain("Trailblazer");
  });

  it("offers canonical Quick Add only with approved write authority and keeps existing other tags", async () => {
    await act(async () => root.render(React.createElement(TagsTab, { userId: 1, tags: ["vip"], canWrite: true, onRefresh: vi.fn() })));
    expect([...container.querySelectorAll('button')].some(button => button.textContent?.trim() === "Trailblazer")).toBe(true);
    await act(async () => root.render(React.createElement(TagsTab, { userId: 1, tags: ["trailblazer", "vip"], canWrite: false, onRefresh: vi.fn() })));
    expect(container.querySelector('[aria-label="Remove trailblazer"]')).toBeNull();
    expect(container.querySelector('[aria-label="Remove vip"]')).toBeTruthy();
    expect(container.textContent).toContain("Trailblazer");
  });
});


describe("persistent CRM presentation/source safeguards", () => {
  // This is source preservation, not runtime route or financial acceptance.
  const root = path.resolve(import.meta.dirname, "../../../..");
  const original = "/home/ubuntu/jlt-booking-portal";
  const pages = ["AgentCrm", "ContractEvidenceViewer", "CrmCampaigns", "CrmChangeRequests", "CrmPaymentConfig", "CrmPipeline", "CrmProspects", "EmailMarketing", "JoinSessions", "Memberships", "OrbitAccess", "ProspectDetail", "PublicProfiles", "RecruitmentDashboard", "RecruitmentPipeline", "RecruitmentProspectDetail", "WorkflowBuilder", "MembershipPaymentIssues", "EmailBrandingEditor", "PartnerManager", "RecruitmentSignupLink"];
  const files = [...pages.map(name => `client/src/pages/crm/${name}.tsx`), "client/src/pages/admin/AbandonedSignups.tsx", "client/src/pages/admin/AdminUsers.tsx", "client/src/components/payment-followups/PaymentFollowups.tsx", "client/src/components/payment-followups/PaymentFollowupDigestControls.tsx", "client/src/components/CrmSupplierAccess.tsx", "client/src/components/AgentMergeDialog.tsx", "client/src/components/AgentMergeHistory.tsx"];
  const parse = (file: string, base = root) => ts.createSourceFile(file, fs.readFileSync(path.join(base, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const printer = ts.createPrinter({ removeComments: true });
  const print = (node: ts.Node, source: ts.SourceFile) => printer.printNode(ts.EmitHint.Unspecified, node, source);
  function calls(source: ts.SourceFile) {
    const result: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(useQuery|useMutation|mutate|mutateAsync|invalidate|refetch)$/.test(node.expression.name.text)) result.push(print(node, source));
      ts.forEachChild(node, visit);
    }
    visit(source); return result;
  }
  function warningText(source: ts.SourceFile) {
    const result: string[] = [];
    function visit(node: ts.Node) {
      if (ts.isJsxText(node) && /(?:not |never |cannot|could not|unknown|unavailable|review|required|warning|uncertain|preserved|historic|missing|incomplete|partial|acceptance|delivery)/i.test(node.text)) result.push(node.text.replace(/\s+/g, " ").trim());
      if (ts.isStringLiteral(node) && /(?:could not|never automatically|uncertain|cannot|provider acceptance|must |required|unavailable|incomplete|not recorded)/i.test(node.text)) result.push(node.text);
      ts.forEachChild(node, visit);
    }
    visit(source); return result;
  }

  it("parses all 28 existing CRM sources and the owned recognition helper without syntax diagnostics", () => {
    for (const file of [...files, "client/src/pages/crm/TrailblazerPresentation.tsx"]) expect((parse(file) as any).parseDiagnostics, file).toEqual([]);
  });

  it("retains every original query, mutation, payload, refresh and invalidation expression exactly", () => {
    for (const file of files) expect(calls(parse(file)), file).toEqual(calls(parse(file, original)));
  });

  it("retains original source warning and unavailable/evidence text", () => {
    for (const file of files) {
      const current = warningText(parse(file));
      for (const warning of warningText(parse(file, original))) expect(current, `${file}: ${warning}`).toContain(warning);
    }
  });

  it("adds presentation markers across every owned source and bounds local tables and dialogs", () => {
    for (const file of files) {
      const source = parse(file);
      expect(source.text, file).toMatch(/portal-(?:page|panel|filters|action-row|form-grid)/);
      function visit(node: ts.Node) {
        if (ts.isJsxElement(node) && /^(Table|table)$/.test(node.openingElement.tagName.getText(source))) {
          const parent = node.parent;
          expect(ts.isJsxElement(parent) && parent.openingElement.attributes.getText(source).includes("portal-table-scroll"), file).toBe(true);
        }
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(DialogContent|AlertDialogContent)$/.test(node.tagName.getText(source))) {
          const attrs = node.attributes.getText(source);
          expect(attrs, file).toContain("max-h-[calc(100dvh-2rem)]");
          expect(attrs, file).toContain("overflow-y-auto");
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(fs.readFileSync(path.join(root, "client/src/styles/portal-redesign.css"), "utf8")).toContain("@layer components");
  });
});
