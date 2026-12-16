// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  reads: {} as Record<string, any>,
  mutations: [] as { path: string; input: any }[],
  user: { id: 901, role: "super_admin", readOnly: false, isActive: true } as any,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock("wouter", () => ({ useSearch: () => "", useLocation: () => ["/crm/agents", vi.fn()], Link: ({ children, href }: any) => <a href={href}>{children}</a> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any => new Proxy(() => undefined, {
    get: (_target, property: string) => {
      const path = parts.join(".");
      if (property === "useQuery") return () => ({ data: state.reads[path], isLoading: false, isFetching: false, isError: false, refetch: vi.fn() });
      if (property === "useMutation") return () => ({ isPending: false, reset: vi.fn(), mutate: (input: any) => state.mutations.push({ path, input }) });
      if (property === "useUtils") return () => proxy(["utils"]);
      if (property === "invalidate") return vi.fn();
      return proxy([...parts, property]);
    },
  });
  return { trpc: proxy() };
});

import AgentCrm from "./AgentCrm";
import MembershipPaymentIssues from "./MembershipPaymentIssues";
import CrmPaymentConfig from "./CrmPaymentConfig";
import CrmChangeRequests from "./CrmChangeRequests";
import WorkflowBuilder from "./WorkflowBuilder";
import CrmProspects from "./CrmProspects";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  state.reads = {};
  state.mutations = [];
  state.user = { id: 901, role: "super_admin", readOnly: false, isActive: true };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(component: React.ReactNode) { await act(async () => root.render(component)); }
async function click(text: string, scope: ParentNode = host) {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent?.trim() === text);
  expect(button, text).toBeTruthy(); await act(async () => button!.click());
}
async function enter(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CRM operational compositions", () => {
  it("groups prospect identity and contact context in the filtered directory without dropping original fields", async () => {
    state.reads["crm.prospects.list"] = [
      { id: 1, firstName: "Ada", lastName: "Prospect", email: "ada@example.test", phone: "07123456789", uniqueAgentId: "TEST-1", stage: "New Enquiry", tags: ["prospect"], createdAt: "2026-12-01" },
      { id: 2, firstName: "Ben", lastName: "Prospect", email: "ben@example.test", phone: null, uniqueAgentId: null, stage: "Won", tags: [], createdAt: "2026-12-02" },
    ];
    await render(<CrmProspects />);
    const directory = host.querySelector('section[aria-label="Prospect directory"]')!;
    expect(directory.querySelectorAll("thead th")).toHaveLength(5);
    const cells = directory.querySelectorAll("tbody tr:first-child td");
    expect(cells[0].textContent).toContain("Ada Prospect");
    expect(cells[0].textContent).toContain("ada@example.test");
    expect(cells[1].textContent).toContain("07123456789");
    expect(cells[1].textContent).toContain("TEST-1");
    expect(cells[2].textContent).toContain("New Enquiry");
    expect(cells[2].textContent).toContain("prospect");
    await enter(directory.querySelector("input")!, "Ada");
    expect(directory.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(directory.querySelector("table")!.closest(".portal-table-scroll")).toBeTruthy();
    expect(state.mutations).toEqual([]);
  });

  it("integrates the actual canonical directory filters with the working table and keeps export in the hero", async () => {
    state.reads["crm.agentCrm.list"] = [
      { id: 1, name: "Recognised agent", email: "first@example.test", tags: ["trailblazer"], crmProfile: { membershipTier: "First Class", agentStatus: "active" } },
      { id: 2, name: "Other agent", email: "other@example.test", tags: [], crmProfile: { membershipTier: "Business Class", agentStatus: "paused" } },
    ];
    await render(<AgentCrm />);
    const directory = host.querySelector('section[aria-label="Agent directory"]')!;
    expect(directory.querySelector('[aria-label="Filter agents"]')).toBeTruthy();
    expect(directory.querySelector("table")).toBeTruthy();
    expect(directory.querySelector('[aria-label="Search agents"]')).toBeTruthy();
    expect(Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("Export CSV"))?.closest("section")).toBeNull();
    const filter = Array.from(directory.querySelectorAll("label")).find(label => label.textContent?.includes("Trailblazers only"))!.querySelector("input")!;
    await act(async () => filter.click());
    expect(directory.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(directory.querySelector("tbody")!.textContent).toContain("Recognised agent");
    await click("Clear filters"); expect(directory.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(state.mutations).toEqual([]);
  });

  it("keeps the original issue queue ahead of health, policy controls and the one staff digest", async () => {
    state.reads["membershipPayments.listIssues"] = { items: [], total: 0, page: 1, totalPages: 1 };
    await render(<MembershipPaymentIssues />);
    const queue = host.querySelector('section[aria-label="Current payment issue queue"]')!;
    const rail = host.querySelector('aside[aria-label="Payment health and staff reminders"]')!;
    expect(queue).toBeTruthy(); expect(rail).toBeTruthy();
    expect(queue.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(queue.querySelector('[aria-label="Search payment issues by agent, email or ID"]')).toBeTruthy();
    expect(rail.textContent).toContain("Payment automation health");
    expect(rail.textContent).toContain("does not sync the provider or collect");
    expect(host.querySelectorAll('[aria-label="Payment follow-up staff reminders"]')).toHaveLength(1);
    expect(rail.querySelector('[aria-label="Payment follow-up staff reminders"]')).toBeTruthy();
    expect(state.mutations).toEqual([]);
  });

  it("does not expose the payment queue or policy rail to an agent role", async () => {
    state.user = { id: 9, role: "agent" };
    await render(<MembershipPaymentIssues />);
    expect(host.textContent).toContain("restricted to authorised staff");
    expect(host.querySelector("aside")).toBeNull(); expect(host.querySelector("form")).toBeNull();
    expect(state.mutations).toEqual([]);
  });

  it("separates payment link editing from contract templates without changing the save payload", async () => {
    state.reads["crm.paymentConfig.get"] = { stripeJoiningFeeUrl: "https://example.test/join", businessClassDay1Url: "https://example.test/day1" };
    state.reads["crm.contractTemplates.list"] = [];
    await render(<CrmPaymentConfig />);
    const links = host.querySelector('section[aria-label="Onboarding payment links"]')!;
    const templates = host.querySelector('aside[aria-label="Contract templates"]')!;
    expect(links.querySelectorAll("input")).toHaveLength(7);
    expect(templates.querySelector('input[type="file"]')).toBeTruthy();
    expect(links.textContent).toContain("Save Payment Config");
    await click("Save Payment Config", links);
    expect(state.mutations).toEqual([{ path: "crm.paymentConfig.upsert", input: {
      stripeJoiningFeeUrl: "https://example.test/join", businessClassDay1Url: "https://example.test/day1",
      businessClassDay15Url: null, businessClassDay28Url: null, firstClassDay1Url: null, firstClassDay15Url: null, firstClassDay28Url: null,
    } }]);
  });

  it("retains review/apply and its optional note in the real queue/detail interaction", async () => {
    state.reads["crm.agentCrm.listChangeRequests"] = [{ agentName: "Review agent", agentEmail: "review@example.test", request: {
      id: 18, fieldLabel: "Mobile", requestedValue: "07123456789", currentValue: "07000000000", status: "pending", createdAt: "2026-12-01", reason: "New number",
    } }];
    await render(<CrmChangeRequests />);
    const queue = host.querySelector('section[aria-label="Profile update review queue"]')!;
    const rail = host.querySelector('aside[aria-label="Review scope"]')!;
    expect(queue.textContent).toContain("07000000000"); expect(queue.textContent).toContain("07123456789");
    expect(rail.querySelector('[role="combobox"]')).toBeTruthy();
    await click("Review", queue);
    const dialog = document.querySelector('[role="dialog"]')!;
    await enter(dialog.querySelector("textarea")!, "Verified by staff");
    const approve = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.includes("Approve & Apply"))!;
    await act(async () => approve.click());
    expect(state.mutations).toEqual([{ path: "crm.agentCrm.reviewChangeRequest", input: { id: 18, action: "approve", adminNote: "Verified by staff" } }]);
  });

  it("keeps stage workflows primary with the original template variables in a dedicated reference rail", async () => {
    state.reads["recruitmentWorkflow.listWorkflows"] = [];
    await render(<WorkflowBuilder />);
    const main = host.querySelector('section[aria-label="Recruitment email sequences"]')!;
    const rail = host.querySelector('aside[aria-label="Template reference"]')!;
    expect(main).toBeTruthy(); expect(rail).toBeTruthy();
    expect(main.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rail.textContent).toContain("{{applicationLink}}");
    expect(rail.textContent).toContain("{{discoveryCallDate}}");
    expect(Array.from(host.querySelectorAll("button")).some(button => button.textContent?.includes("Process Now"))).toBe(true);
    expect(state.mutations).toEqual([]);
  });
});
