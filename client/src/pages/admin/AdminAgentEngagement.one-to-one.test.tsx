// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  records: [] as any[],
  list: vi.fn(),
  update: vi.fn(),
  log: vi.fn(),
  create: vi.fn(),
  invalidate: vi.fn(),
  refetch: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network is forbidden in engagement UI tests");
  }),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      agentDevelopment: {
        admin: {
          engagementCases: { invalidate: state.invalidate },
          getEngagementCase: { invalidate: state.invalidate },
        },
      },
    }),
    users: { listAgents: { useQuery: () => ({ data: [] }) } },
    agentDevelopment: {
      admin: {
        engagementCases: {
          useQuery: (input: { status: string }) => {
            state.list(input);
            return {
              data: state.records.filter(
                row => input.status === "all" || row.case.status === input.status
              ),
              isLoading: false,
              error: null,
              refetch: state.refetch,
            };
          },
        },
        getEngagementCase: {
          useQuery: (input: { caseId: number }, options: { enabled: boolean }) => ({
            data: options.enabled
              ? state.records.find(row => row.case.id === input.caseId)
              : undefined,
            isLoading: false,
            error: null,
            refetch: state.refetch,
          }),
        },
        updateEngagementCase: {
          useMutation: () => ({ mutate: state.update, isPending: false }),
        },
        logEngagementInteraction: {
          useMutation: () => ({ mutate: state.log, isPending: false }),
        },
        createEngagementCase: {
          useMutation: () => ({ mutate: state.create, isPending: false }),
        },
      },
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/pages/staff/StaffWorkspace", async importOriginal => ({
  ...(await importOriginal<typeof import("@/pages/staff/StaffWorkspace")>()),
  useStaffAuthority: () => ({
    instructor: false,
    engagement: true,
    schemaAvailable: true,
    courseIds: [],
  }),
}));

import AdminAgentEngagement from "./AdminAgentEngagement";
import StaffCheckIns from "../staff/StaffCheckIns";

const legacyStatuses = ["active", "waiting", "monitoring", "closed"] as const;
const requiredStatus = "one_to_one_required";
let root: Root;
let container: HTMLDivElement;

function record(id: number, status: string, name: string) {
  return {
    case: {
      id,
      agentId: id + 100,
      status,
      riskReason: "Needs support with bookings",
      openedAt: new Date("2026-12-01T12:00:00Z"),
      nextFollowUpAt: null,
      lastContactAt: null,
      outcome: null,
    },
    agent: { id: id + 100, name, email: `agent${id}@example.test` },
    interactions: [],
    latestInteraction: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.network(); } });
  state.records = [
    record(1, "active", "Active Agent"),
    record(2, requiredStatus, "Required Agent"),
  ];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  expect(state.create).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

async function mount(page: "admin" | "staff") {
  await act(async () => root.render(
    page === "admin"
      ? React.createElement(AdminAgentEngagement)
      : React.createElement(StaffCheckIns, { learners: [] })
  ));
}
function select(label: string): HTMLSelectElement {
  const control = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
    ?? Array.from(container.querySelectorAll("label"))
      .find(node => node.querySelector("span")?.textContent === label)
      ?.querySelector<HTMLSelectElement>("select");
  expect(control, `select ${label}`).toBeTruthy();
  return control!;
}
function options(control: HTMLSelectElement) {
  return Array.from(control.options).map(option => ({ value: option.value, label: option.textContent }));
}
async function change(control: HTMLSelectElement, value: string) {
  await act(async () => {
    control.value = value;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function clickButton(text: string, exact = true) {
  const node = Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
    .find(button => exact ? button.textContent?.trim() === text : button.textContent?.includes(text));
  expect(node, `button ${text}`).toBeTruthy();
  await act(async () => node!.click());
}
async function fillSummary(text: string) {
  const node = container.querySelector<HTMLTextAreaElement>("textarea");
  expect(node).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, text);
    node!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function openAdmin(status = requiredStatus) {
  await mount("admin");
  await change(select("Engagement case filter"), status);
  await clickButton(status === requiredStatus ? "Required Agent" : "Active Agent", false);
}
async function openStaff(status = requiredStatus) {
  await mount("staff");
  await change(select("Check-in status"), status);
  await clickButton(status === requiredStatus ? "Required Agent" : "Active Agent", false);
}

// The pages and their native controls are real; only RPC and authority are mocked.
describe("admin 1:1 required engagement status", () => {
  it("retains the active default and every list option, and sends the selected filter", async () => {
    await mount("admin");
    const filter = select("Engagement case filter");
    expect(filter.value).toBe("active");
    expect(state.list).toHaveBeenLastCalledWith({ status: "active" });
    expect(options(filter).map(option => option.value)).toEqual([...legacyStatuses, requiredStatus, "all"]);
    expect(options(filter)).toContainEqual({ value: requiredStatus, label: "1:1 required" });
    await change(filter, requiredStatus);
    expect(state.list).toHaveBeenLastCalledWith({ status: requiredStatus });
    const badge = container.querySelector("section button span");
    expect(badge?.textContent).toBe("1:1 required");
    expect(badge?.className).toContain("bg-violet-100");
    expect(container.textContent).not.toContain(requiredStatus);
    expect(container.textContent).not.toContain("Active Agent");
  });

  it("saves the selected raw status through the actual case editor", async () => {
    await openAdmin("active");
    const editor = select("Case status");
    expect(options(editor).map(option => option.value)).toEqual([...legacyStatuses, requiredStatus]);
    await change(editor, requiredStatus);
    await clickButton("Save case details");
    expect(state.update).toHaveBeenCalledTimes(1);
    expect(state.update).toHaveBeenCalledWith({
      caseId: 1, status: requiredStatus, ownerId: null, nextFollowUpAt: null,
    });
  });

  it("hydrates an existing required status and includes it in the log payload", async () => {
    await openAdmin();
    expect(select("Case status").value).toBe(requiredStatus);
    await fillSummary("Discussed support and next steps");
    await clickButton("Log check-in");
    expect(state.log).toHaveBeenCalledTimes(1);
    expect(state.log).toHaveBeenCalledWith({
      caseId: 2, channel: "call", summary: "Discussed support and next steps",
      outcome: null, nextFollowUpAt: null, status: requiredStatus,
    });
  });

  it.each(legacyStatuses)("preserves and hydrates existing %s cases", async status => {
    state.records = [record(1, status, "Active Agent")];
    await openAdmin(status);
    expect(select("Case status").value).toBe(status);
    await clickButton("Save case details");
    expect(state.update).toHaveBeenCalledWith({
      caseId: 1, status, ownerId: null, nextFollowUpAt: null,
    });
  });

  it("hydrates the newly selected case rather than retaining the previous editor state", async () => {
    await mount("admin");
    await change(select("Engagement case filter"), "all");
    await clickButton("Active Agent", false);
    expect(select("Case status").value).toBe("active");
    await clickButton("Required Agent", false);
    expect(select("Case status").value).toBe(requiredStatus);
    await clickButton("Save case details");
    expect(state.update).toHaveBeenLastCalledWith({
      caseId: 2, status: requiredStatus, ownerId: null, nextFollowUpAt: null,
    });
  });
});

describe("staff 1:1 required check-in status", () => {
  it("retains the active default and existing list options, and sends the chosen filter", async () => {
    await mount("staff");
    const filter = select("Check-in status");
    expect(filter.value).toBe("active");
    expect(state.list).toHaveBeenLastCalledWith({ status: "active" });
    expect(options(filter).map(option => option.value)).toEqual([...legacyStatuses, requiredStatus, "all"]);
    expect(options(filter)).toContainEqual({ value: requiredStatus, label: "1:1 required" });
    await change(filter, requiredStatus);
    expect(state.list).toHaveBeenLastCalledWith({ status: requiredStatus });
    const badge = container.querySelector("button span");
    expect(badge?.textContent).toBe("1:1 required");
    expect(badge?.className).toContain("bg-violet-100");
    expect(container.textContent).not.toContain(requiredStatus);
  });

  it("offers the new post-contact option and submits its raw value", async () => {
    await openStaff("active");
    const editor = select("Status after contact");
    expect(options(editor).map(option => option.value)).toEqual([...legacyStatuses, requiredStatus]);
    expect(options(editor)).toContainEqual({ value: requiredStatus, label: "1:1 required" });
    await change(editor, requiredStatus);
    await fillSummary("Follow-up support required");
    await clickButton("Record check-in");
    expect(state.log).toHaveBeenCalledTimes(1);
    expect(state.log).toHaveBeenCalledWith({
      caseId: 1, channel: "call", summary: "Follow-up support required",
      outcome: null, status: requiredStatus, nextFollowUpAt: null,
    });
  });

  it("hydrates existing required status and displays a human current-status label", async () => {
    await openStaff();
    expect(select("Status after contact").value).toBe(requiredStatus);
    expect(container.textContent).toContain("Current status: 1:1 required");
    expect(container.textContent).not.toContain(requiredStatus);
    await fillSummary("Discussed individual support");
    await clickButton("Record check-in");
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ caseId: 2, status: requiredStatus }));
  });

  it.each(legacyStatuses)("retains existing %s status when logging contact", async status => {
    state.records = [record(1, status, "Active Agent")];
    await openStaff(status);
    expect(select("Status after contact").value).toBe(status);
    await fillSummary("Existing status remains unchanged");
    await clickButton("Record check-in");
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ caseId: 1, status }));
  });
});
