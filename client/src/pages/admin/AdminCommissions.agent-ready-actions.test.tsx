// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  reads: vi.fn(),
  cacheWrites: vi.fn(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  network: vi.fn(() => { throw new Error("Network forbidden in agent-ready action tests"); }),
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: transport.toast }));
vi.mock("@/lib/trpc", () => {
  const cache = new Map<string, unknown>();
  const branch = (path = ""): any => {
    if (cache.has(path)) return cache.get(path);
    const node = new Proxy({}, { get(_target, property: string) {
      if (property === "useUtils") return () => branch();
      if (property === "useQuery") return (input?: unknown, options?: unknown) => {
        transport.reads(path, input, options);
        return { data: transport.data[path], isLoading: false, isPending: false, isError: false, error: null };
      };
      if (property === "useMutation") return () => {
        transport.mutations[path] ??= vi.fn();
        return { mutate: transport.mutations[path], isPending: false };
      };
      if (["invalidate", "cancel", "setData"].includes(property))
        return (...args: unknown[]) => transport.cacheWrites(path, property, ...args);
      if (property === "getData") return () => transport.data[path];
      return branch(path ? `${path}.${property}` : property);
    } });
    cache.set(path, node);
    return node;
  };
  return { trpc: branch() };
});

// Deliberately import the actual page: its actual dialog, Radix/native controls,
// money/date/list helpers and key-based identity reset all remain unmocked.
import AdminCommissions from "./AdminCommissions";

const ready = (patch: Record<string, unknown> = {}) => ({
  id: 501, agentId: 21, agentName: "Synthetic Alpha Agent", agentEmail: "alpha@example.test",
  agentPortalStatus: "active", clientName: "Synthetic Alpha Client", ptsRef: "PTS-00501",
  topdogRef: "TD-501", departureDate: "2026-12-16", finalSupplierPaymentDate: "2026-12-15",
  expectedCommission: "125.50", commissionVat: "25.10", agentCanReceiveReminder: true, ...patch,
});
const files = () => [ready(), ready({ id: 502, agentId: 22, agentName: "Synthetic Beta Agent",
  agentEmail: "beta@example.test", clientName: "Synthetic Beta Client", ptsRef: "PTS-00502",
  topdogRef: "TD-502", expectedCommission: "399.25", commissionVat: "79.85",
  agentPortalStatus: "suspended", agentCanReceiveReminder: false, departureDate: "2026-12-19" }),
  ready({ id: 503, agentId: 23, agentName: "Synthetic Gamma Agent", clientName: "Synthetic Gamma Client",
    agentPortalStatus: "cancelled", ptsRef: "PTS-503", topdogRef: "TD-503", commissionVat: null,
    expectedCommission: "2.00", agentCanReceiveReminder: false, departureDate: null })];
const claim = (patch: Record<string, unknown> = {}) => ({
  id: 81, bookingId: 181, agentId: 21, agentName: "Synthetic Claim Agent", agentEmail: "claim@example.test",
  status: "processing", claimedAt: "2026-12-02", paidAt: null, paidByName: null, vatAmount: "12.50",
  inContractHold: false, membershipArrearsHold: false,
  booking: { clientName: "Synthetic Existing Claim", ptsRef: "PTS-181", departureDate: "2026-12-19", expectedCommission: 250 },
  ...patch,
});
let container: HTMLDivElement;
let root: Root;
const text = (node: Node | null) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const button = (label: string, scope: ParentNode = container) => {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => text(node) === label);
  expect(found, `Actual button: ${label}`).toBeTruthy();
  return found!;
};
const row = (id: number) => {
  const found = container.querySelector<HTMLTableRowElement>(`tr[data-agent-ready-booking-id="${id}"]`);
  expect(found, `Actual booking row ${id}`).toBeTruthy();
  return found!;
};
const ids = () => Array.from(container.querySelectorAll<HTMLTableRowElement>("tr[data-agent-ready-booking-id]"))
  .map(node => Number(node.dataset.agentReadyBookingId));
const select = (label: string) => {
  const found = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(found, `Native select ${label}`).toBeTruthy();
  return found!;
};
const dialog = () => {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(found, "Actual Radix action dialog").toBeTruthy();
  return found!;
};
const field = (label: string) => {
  const found = Array.from(dialog().querySelectorAll<HTMLLabelElement>("label")).find(node => text(node) === label);
  expect(found, `Actual field label ${label}`).toBeTruthy();
  const input = document.getElementById(found!.htmlFor) as HTMLInputElement | HTMLTextAreaElement;
  expect(input).toBeTruthy();
  return input;
};
async function click(node: HTMLElement) { await act(async () => node.click()); }
async function input(node: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
  await act(async () => node.dispatchEvent(new Event("input", { bubbles: true })));
  expect(node.value).toBe(value);
}
async function choose(node: HTMLSelectElement, value: string) {
  expect(Array.from(node.options).some(option => option.value === value)).toBe(true);
  await act(async () => { node.value = value; node.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(node.value).toBe(value);
}
async function tab(label: string) {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(node => text(node).startsWith(label));
  expect(found).toBeTruthy();
  await act(async () => { found!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); found!.click(); });
  expect(found!.getAttribute("aria-selected")).toBe("true");
}
async function mount() { await act(async () => root.render(<AdminCommissions />)); await tab("Agent-ready, unclaimed"); }
function noActions() {
  for (const mutation of Object.values(transport.mutations)) expect(mutation).not.toHaveBeenCalled();
  expect(transport.cacheWrites).not.toHaveBeenCalled();
  expect(transport.network).not.toHaveBeenCalled();
}
function expectIdentity(id: number, agentId: number, agentName: string, client: string, pts: string, td: string) {
  expect(text(dialog())).toContain(`${client} — Booking #${id}`);
  expect(text(dialog())).toContain(`Agent: ${agentName} (#${agentId})`);
  expect(text(dialog())).toContain(`PTS ref: ${pts}`);
  expect(text(dialog())).toContain(`TopDog ref: ${td}`);
}
function allRowActionsDisabled(disabled: boolean) {
  for (const id of ids()) for (const label of ["Request top-up", "Admin claim"])
    expect(button(label, row(id)).disabled).toBe(disabled);
}

beforeEach(() => {
  vi.clearAllMocks();
  transport.mutations = {};
  transport.data = { "commissionClaims.all": [claim()], "commissionClaims.previewVatFromCsv": [], "commissionDue.agentReadyUnclaimed": files() };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
  window.history.replaceState(null, "", "/commissions-admin");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("AdminCommissions agent-ready actions — actual page and actual dialog", () => {
  it("shows only exact suspended/cancelled row status badges beside the saved agent name, never inferring status from reminder eligibility", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [
      ready({ id: 501, agentCanReceiveReminder: false }),
      ready({ id: 502, agentPortalStatus: "suspended", agentCanReceiveReminder: true }),
      ready({ id: 503, agentPortalStatus: "cancelled", agentCanReceiveReminder: true }),
      ...["in_notice", "paused", "onboarding", "archived", "Suspended", "Cancelled", "", null, undefined]
        .map((status, index) => ready({ id: 504 + index, agentPortalStatus: status, agentCanReceiveReminder: false })),
    ];
    await mount();
    for (const id of ids()) {
      const agentCell = row(id).cells[2];
      const badges = Array.from(agentCell.querySelectorAll('[data-slot="badge"]'));
      expect(badges.map(text)).toEqual(id === 502 ? ["Suspended"] : id === 503 ? ["Cancelled"] : []);
      if (badges.length) expect(badges[0].parentElement!.querySelector("p")!.title).toBe("Synthetic Alpha Agent");
      expect(button("Request top-up", row(id)).disabled).toBe(false);
      expect(button("Admin claim", row(id)).disabled).toBe(false);
    }
    noActions();
  });

  it.each(["Request top-up", "Admin claim"])("opening and cancelling %s transfers the selected row, locks all row action buttons, preserves Open and performs no mutation", async label => {
    await mount();
    await choose(select("Sort agent-ready files"), "commission-highest");
    expect(ids()).toEqual([502, 501, 503]);
    await click(button(label, row(502)));
    expectIdentity(502, 22, "Synthetic Beta Agent", "Synthetic Beta Client", "PTS-00502", "TD-502");
    expect(text(dialog())).not.toContain("Synthetic Alpha Client");
    if (label === "Admin claim") {
      expect(field("Gross commission (£)").value).toBe("399.25");
      expect((field("Gross commission (£)") as HTMLInputElement).readOnly).toBe(true);
      expect(field("VAT amount (£)").value).toBe("79.85");
    }
    allRowActionsDisabled(true);
    const open = row(502).querySelector<HTMLAnchorElement>('a[href="/bookings/502"]')!;
    expect(text(open)).toBe("Open"); expect(open.target).toBe("_blank"); expect(open.rel).toBe("noopener noreferrer");
    expect(open.hasAttribute("disabled")).toBe(false);
    noActions();
    await click(button("Cancel", dialog()));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    allRowActionsDisabled(false); noActions();
  });

  it("sends only the explicitly selected booking/agent top-up payload, not a neighbouring sorted row or existing claim mutation", async () => {
    await mount(); await choose(select("Sort agent-ready files"), "commission-highest");
    await click(button("Request top-up", row(502))); noActions();
    await input(field("Top-up amount (£)"), "12.34"); await input(field("Note to agent"), "  Synthetic PTS shortfall  ");
    noActions(); await click(button("Send top-up request", dialog()));
    const mutation = transport.mutations["commissionDue.requestTopUp"];
    expect(mutation).toHaveBeenCalledOnce();
    expect(mutation.mock.calls[0][0]).toEqual({ bookingId: 502, expectedAgentId: 22, agentReadyUnclaimedOnly: true, amountPence: 1234, note: "Synthetic PTS shortfall" });
    expect(transport.mutations["commissionDue.adminClaimAgentReady"]).not.toHaveBeenCalled();
    expect(transport.mutations["commissionClaims.requestTopUp"]).not.toHaveBeenCalled();
    allRowActionsDisabled(true); expect(button("Cancel", dialog()).disabled).toBe(true);
    expect(button("Send top-up request", dialog()).disabled).toBe(true);
    await click(button("Send top-up request", dialog())); expect(mutation).toHaveBeenCalledOnce();
    expect(transport.cacheWrites).not.toHaveBeenCalled();
  });

  it("claims for the actual selected owner with the saved VAT and explicit real completion/supplier controls, never marking Paid", async () => {
    await mount(); await click(button("Admin claim", row(502))); noActions();
    expect(field("VAT amount (£)").value).toBe("79.85");
    expect(button("Confirm admin claim", dialog()).disabled).toBe(true);
    const complete = dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(complete.getAttribute("aria-checked")).toBe("false");
    await click(complete);
    await choose(dialog().querySelector<HTMLSelectElement>('select[aria-label="Key transfer suppliers on this file"]')!, "yes");
    noActions(); await click(button("Confirm admin claim", dialog()));
    const mutation = transport.mutations["commissionDue.adminClaimAgentReady"];
    expect(mutation).toHaveBeenCalledOnce();
    expect(mutation.mock.calls[0][0]).toEqual({ bookingId: 502, expectedAgentId: 22, vatAmount: 79.85,
      bookingCompleteConfirmed: true, hasKeyTransferSupplier: true, confirmOutstandingActions: true });
    for (const [path, spy] of Object.entries(transport.mutations)) if (path !== "commissionDue.adminClaimAgentReady") expect(spy).not.toHaveBeenCalled();
    expect(transport.cacheWrites).not.toHaveBeenCalled(); allRowActionsDisabled(true);
  });

  it.each(["Request top-up", "Admin claim"])("a confirmed %s success closes the real dialog, refreshes relevant caches and re-enables row actions without another mutation", async label => {
    await mount(); await click(button(label, row(502)));
    if (label === "Request top-up") {
      await input(field("Top-up amount (£)"), "12.34");
    } else {
      await click(dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!);
      await choose(dialog().querySelector<HTMLSelectElement>("select")!, "no");
    }
    noActions();
    await click(button(label === "Request top-up" ? "Send top-up request" : "Confirm admin claim", dialog()));
    const path = label === "Request top-up" ? "commissionDue.requestTopUp" : "commissionDue.adminClaimAgentReady";
    const mutation = transport.mutations[path];
    const callbacks = mutation.mock.calls[0][1];
    await act(async () => { callbacks.onSuccess({ success: true }); callbacks.onSettled(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull(); allRowActionsDisabled(false);
    expect(mutation).toHaveBeenCalledOnce();
    for (const [otherPath, spy] of Object.entries(transport.mutations)) if (otherPath !== path) expect(spy).not.toHaveBeenCalled();
    expect(transport.cacheWrites.mock.calls).toEqual([
      ["commissionClaims.all", "invalidate"], ["commissionDue.agentReadyUnclaimed", "invalidate"],
      ["commissionDue.list", "invalidate"], ["bookings.byId", "invalidate", { id: 502 }],
      ["notes.list", "invalidate", { bookingId: 502 }], ["bookings.pipelineHistory", "invalidate", { bookingId: 502 }],
    ]);
    expect(transport.toast.success).toHaveBeenCalledOnce(); expect(transport.toast.error).not.toHaveBeenCalled();
  });

  it("replaces suspended/cancelled badges from updated query rows and does not retain the previous row's label after sorting", async () => {
    await mount();
    expect(Array.from(row(502).cells[2].querySelectorAll('[data-slot="badge"]')).map(text)).toEqual(["Suspended"]);
    expect(Array.from(row(503).cells[2].querySelectorAll('[data-slot="badge"]')).map(text)).toEqual(["Cancelled"]);
    transport.data["commissionDue.agentReadyUnclaimed"] = files().map(file => ({ ...file, agentPortalStatus: file.id === 501 ? "cancelled" : "active" }));
    await act(async () => root.render(<AdminCommissions />));
    await choose(select("Sort agent-ready files"), "commission-highest");
    expect(ids()).toEqual([502, 501, 503]);
    expect(Array.from(row(501).cells[2].querySelectorAll('[data-slot="badge"]')).map(text)).toEqual(["Cancelled"]);
    for (const id of [502, 503]) expect(row(id).cells[2].querySelectorAll('[data-slot="badge"]')).toHaveLength(0);
    noActions();
  });

  it("resets amount, note, VAT and declarations when cancelling then opening a different mode or booking", async () => {
    await mount(); await click(button("Request top-up", row(501)));
    await input(field("Top-up amount (£)"), "10.99"); await input(field("Note to agent"), "Do not leak to another row");
    await click(button("Cancel", dialog())); await click(button("Request top-up", row(502)));
    expect(field("Top-up amount (£)").value).toBe(""); expect(field("Note to agent").value).toBe("");
    await click(button("Cancel", dialog())); await click(button("Admin claim", row(501)));
    await input(field("VAT amount (£)"), "5.00");
    await click(dialog().querySelector<HTMLButtonElement>('[role="checkbox"]')!);
    await choose(dialog().querySelector<HTMLSelectElement>("select")!, "no");
    await click(button("Cancel", dialog())); await click(button("Admin claim", row(502)));
    expect(field("VAT amount (£)").value).toBe("79.85");
    expect(dialog().querySelector('[role="checkbox"]')!.getAttribute("aria-checked")).toBe("false");
    expect(dialog().querySelector<HTMLSelectElement>("select")!.value).toBe("");
    await click(button("Cancel", dialog())); await click(button("Admin claim", row(503)));
    expect(field("VAT amount (£)").value).toBe(""); noActions();
  });

  it("keeps the complete 31-row queue and all existing native filter/sort semantics without invoking any action", async () => {
    const all = Array.from({ length: 31 }, (_, index) => ready({ id: 900 + index, agentId: index === 30 ? 22 : 21,
      agentName: index === 30 ? "Synthetic Beta Agent" : "Synthetic Alpha Agent", clientName: `Synthetic Client ${index}`,
      ptsRef: `PTS-FULL-${900 + index}`, expectedCommission: String(index * 10), departureDate: index === 30 ? "2026-12-19" : "2026-12-17" }));
    const snapshot = structuredClone(all); transport.data["commissionDue.agentReadyUnclaimed"] = all;
    await mount(); expect(ids()).toHaveLength(31); expect(row(930)).toBeTruthy();
    const departure = select("Filter agent-ready files by departure"); const sort = select("Sort agent-ready files");
    expect(departure.value).toBe("all"); expect(sort.value).toBe("departure-oldest");
    expect(Array.from(departure.options).map(option => option.value)).toEqual(["all", "passed", "upcoming", "unknown"]);
    expect(Array.from(sort.options).map(option => option.value)).toEqual(["departure-oldest", "departure-newest", "supplier-oldest", "supplier-newest", "agent-az", "client-az", "commission-highest", "commission-lowest"]);
    for (const option of Array.from(sort.options)) { await choose(sort, option.value); expect(ids()).toHaveLength(31); noActions(); }
    await choose(sort, "commission-highest"); expect(ids()[0]).toBe(930);
    await choose(departure, "upcoming"); expect(ids()).toEqual([930]);
    await choose(select("Filter commission claims by agent"), "22");
    await input(container.querySelector<HTMLInputElement>('input[aria-label="Search commission work by client, agent or reference"]')!, "PTS-FULL-930");
    expect(ids()).toEqual([930]); expect(text(container.querySelector('[aria-label="Agent-ready file count"]'))).toBe("Showing 1 of 31 agent-ready unclaimed files.");
    await click(button("Clear filters")); expect(ids()).toHaveLength(31); expect(sort.value).toBe("commission-highest");
    await click(button("Reset view")); expect(sort.value).toBe("departure-oldest"); expect(all).toEqual(snapshot);
    expect(document.querySelector('[role="dialog"]')).toBeNull(); noActions();
    expect(new Set(transport.reads.mock.calls.map(([path]) => path))).toEqual(new Set(["commissionClaims.all", "commissionClaims.previewVatFromCsv", "commissionDue.agentReadyUnclaimed"]));
  });

  it("opening/cancelling actions and changing local view preserve existing processing selection, holds, due rows and paid pagination", async () => {
    transport.data["commissionClaims.all"] = [claim(), claim({ id: 82, inContractHold: true }), claim({ id: 83, membershipArrearsHold: true }),
      claim({ id: 84, status: "awaiting_payment" }), ...Array.from({ length: 26 }, (_, index) => claim({ id: 1000 + index, status: "paid", paidAt: "2026-12-03" }))];
    await mount(); await tab("Processing");
    await click(container.querySelector<HTMLButtonElement>('tr[data-claim-id="81"] [role="checkbox"]')!);
    expect(button("Process in PTS (1)")).toBeTruthy();
    for (const id of [82, 83]) expect(container.querySelector<HTMLButtonElement>(`tr[data-claim-id="${id}"] [role="checkbox"]`)!.disabled).toBe(true);
    await tab("Paid"); await click(button("Next")); expect(text(container)).toContain("Page 2 of 2");
    expect(container.querySelectorAll("tr[data-claim-id]")).toHaveLength(6);
    await tab("Agent-ready, unclaimed"); await click(button("Admin claim", row(502))); await click(button("Cancel", dialog()));
    await choose(select("Sort agent-ready files"), "commission-highest"); await choose(select("Filter agent-ready files by departure"), "unknown");
    await tab("Paid"); expect(container.querySelectorAll("tr[data-claim-id]")).toHaveLength(6); expect(text(container)).toContain("Page 2 of 2");
    await tab("Processing"); expect(container.querySelector('tr[data-claim-id="81"] [role="checkbox"]')!.getAttribute("aria-checked")).toBe("true");
    expect(button("Process in PTS (1)")).toBeTruthy();
    await tab("Due for Payment"); expect(container.querySelectorAll("tr[data-claim-id]")).toHaveLength(1);
    expect(container.querySelector('table[aria-label="Commission claims"] [role="checkbox"]')).toBeNull(); noActions();
  });
});
