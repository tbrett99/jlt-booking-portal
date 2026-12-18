// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  status: {} as Record<string, Record<string, unknown>>,
  reads: vi.fn(),
  cacheWrites: vi.fn(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  network: vi.fn(() => { throw new Error("Network forbidden in agent-ready filter tests"); }),
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

// Mount the real page, router, date/business helpers, native selects and Radix UI.
// Only external tRPC/transport and toast are mocked; mutate spies never send anything.
vi.mock("sonner", () => ({ toast: transport.toast }));
vi.mock("@/lib/trpc", () => {
  const cache = new Map<string, unknown>();
  const branch = (path = ""): any => {
    if (cache.has(path)) return cache.get(path);
    const node = new Proxy({}, { get(_target, property: string) {
      if (property === "useUtils") return () => branch();
      if (property === "useQuery") return (input?: unknown, options?: unknown) => {
        transport.reads(path, input, options);
        return {
          data: transport.data[path], isLoading: false, isPending: false,
          isFetching: false, isError: false, error: null, ...transport.status[path],
        };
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

import AdminCommissions from "./AdminCommissions";

type ReadyFile = {
  id: number;
  agentId: number;
  agentName: string;
  agentEmail: string;
  clientName: string;
  ptsRef: string | null;
  topdogRef: string | null;
  departureDate: Date | string | null;
  finalSupplierPaymentDate: Date | string | null;
  expectedCommission: number | string | null;
  agentCanReceiveReminder: boolean;
};
const ready = (overrides: Partial<ReadyFile> = {}): ReadyFile => ({
  id: 710, agentId: 21, agentName: "Synthetic Agent Needle",
  agentEmail: "needle.agent@example.test", clientName: "Synthetic Client Needle",
  ptsRef: "PTS-ONLY-NEEDLE", topdogRef: "TD-ONLY-NEEDLE",
  departureDate: "2026-12-17", finalSupplierPaymentDate: "2026-12-10",
  expectedCommission: "100.00", agentCanReceiveReminder: true, ...overrides,
});
const orderingFiles = (): ReadyFile[] => [
  ready({ id: 503, agentId: 23, agentName: "Zeta Synthetic", agentEmail: "zeta@example.test", clientName: "Baker Synthetic", ptsRef: "PTS-503", topdogRef: "TD-503", departureDate: "2026-12-20", finalSupplierPaymentDate: "2026-12-15", expectedCommission: "2" }),
  ready({ id: 501, agentId: 21, agentName: "Beta Synthetic", agentEmail: "beta@example.test", clientName: "Zulu Synthetic", ptsRef: "PTS-501", topdogRef: "TD-501", departureDate: "2026-12-16", finalSupplierPaymentDate: "2026-12-18", expectedCommission: "100" }),
  ready({ id: 502, agentId: 22, agentName: "Gamma Synthetic", agentEmail: "gamma@example.test", clientName: "Alpha Synthetic", ptsRef: "PTS-502", topdogRef: "TD-502", departureDate: "2026-12-18", finalSupplierPaymentDate: "2026-12-14", expectedCommission: "10" }),
  ready({ id: 506, agentId: 26, agentName: "Delta Synthetic", agentEmail: "delta@example.test", clientName: "Echo Synthetic", ptsRef: "PTS-506", topdogRef: "TD-506", departureDate: "2026-12-17", finalSupplierPaymentDate: "2026-12-17", expectedCommission: "250.50" }),
];
const unknownFiles = (): ReadyFile[] => [
  ready({ id: 505, agentId: 25, agentName: "Unknown Missing Synthetic", clientName: "Missing Synthetic", ptsRef: "PTS-505", topdogRef: "TD-505", departureDate: null, finalSupplierPaymentDate: null, expectedCommission: null }),
  ready({ id: 504, agentId: 24, agentName: "Unknown Invalid Synthetic", clientName: "Invalid Synthetic", ptsRef: "PTS-504", topdogRef: "TD-504", departureDate: "not-a-date", finalSupplierPaymentDate: "not-a-date", expectedCommission: "not-a-number", agentCanReceiveReminder: false }),
];
const claim = (overrides: Record<string, unknown> = {}) => ({
  id: 81, bookingId: 181, agentId: 21, agentName: "Synthetic Claim Agent",
  agentEmail: "claim.agent@example.test", status: "processing",
  claimedAt: "2026-12-02T10:00:00.000Z", paidAt: null, paidByName: null,
  vatAmount: "12.50", inContractHold: false, membershipArrearsHold: false,
  booking: { clientName: "Synthetic Processing Client", ptsRef: "PTS-CLAIM-181",
    topdogRef: "TD-CLAIM-181", departureDate: "2026-12-19", expectedCommission: 250 },
  ...overrides,
});

let container: HTMLDivElement;
let root: Root;
let allowedReminderCalls: number;
const text = (node: Node | null) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const button = (label: string, scope: ParentNode = container) => {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button"))
    .find(node => text(node) === label);
  expect(found, `button: ${label}`).toBeTruthy();
  return found!;
};
const nativeSelect = (label: string) => {
  const found = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(found, `real native select: ${label}`).toBeTruthy();
  return found!;
};
const departure = () => nativeSelect("Filter agent-ready files by departure");
const sort = () => nativeSelect("Sort agent-ready files");
const agent = () => nativeSelect("Filter commission claims by agent");
const search = () => {
  const found = container.querySelector<HTMLInputElement>('input[aria-label="Search commission work by client, agent or reference"]');
  expect(found).toBeTruthy();
  return found!;
};
const rows = () => Array.from(container.querySelectorAll<HTMLTableRowElement>("tr[data-agent-ready-booking-id]"));
const ids = () => rows().map(row => Number(row.dataset.agentReadyBookingId));
const row = (id: number) => {
  const found = container.querySelector<HTMLTableRowElement>(`tr[data-agent-ready-booking-id="${id}"]`);
  expect(found, `agent-ready booking ${id}`).toBeTruthy();
  return found!;
};
const claimIds = () => Array.from(container.querySelectorAll<HTMLTableRowElement>("tr[data-claim-id]"))
  .map(node => Number(node.dataset.claimId));
const count = (shown: number, total: number) => {
  const found = container.querySelector('p[aria-label="Agent-ready file count"]');
  expect(found).toBeTruthy();
  expect(text(found)).toBe(`Showing ${shown} of ${total} agent-ready unclaimed file${total === 1 ? "" : "s"}.`);
};
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function choose(element: HTMLSelectElement, value: string) {
  expect(Array.from(element.options).some(option => option.value === value)).toBe(true);
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(element.value).toBe(value);
}
async function input(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  await act(async () => element.dispatchEvent(new Event("input", { bubbles: true })));
  expect(element.value).toBe(value);
}
async function selectTab(label: string) {
  const tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find(node => text(node).startsWith(label));
  expect(tab, `tab: ${label}`).toBeTruthy();
  await act(async () => {
    tab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    tab!.click();
  });
  expect(tab!.getAttribute("aria-selected")).toBe("true");
}
async function mountReady() {
  await act(async () => root.render(<AdminCommissions />));
  await selectTab("Agent-ready, unclaimed");
  expect(container.textContent).toContain("Agent-ready, not yet claimed");
}
function noMutations() {
  for (const mutation of Object.values(transport.mutations)) expect(mutation).not.toHaveBeenCalled();
  expect(transport.cacheWrites).not.toHaveBeenCalled();
  expect(transport.network).not.toHaveBeenCalled();
}
function onlyOriginalReads() {
  expect(new Set(transport.reads.mock.calls.map(([path]) => path))).toEqual(new Set([
    "commissionClaims.previewVatFromCsv", "commissionClaims.all", "commissionDue.agentReadyUnclaimed",
  ]));
  for (const [path, queryInput, options] of transport.reads.mock.calls) {
    if (path === "commissionClaims.previewVatFromCsv") {
      expect(queryInput).toEqual({ rows: [] });
      expect(options).toEqual({ enabled: false });
    } else {
      // A re-render may call the hook again, but no server-side filter/sort or per-row request is added.
      expect(queryInput).toBeUndefined();
      expect(options).toBeUndefined();
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  transport.mutations = {};
  transport.status = {};
  transport.data = {
    "commissionClaims.all": [claim()], "commissionDue.agentReadyUnclaimed": orderingFiles(),
    "commissionClaims.previewVatFromCsv": [],
  };
  allowedReminderCalls = 0;
  // Fake Date only: Radix focus and animation timers remain real and cannot deadlock.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
  window.history.replaceState(null, "", "/commissions-admin");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  expect(transport.cacheWrites).not.toHaveBeenCalled();
  for (const [path, mutation] of Object.entries(transport.mutations))
    expect(mutation).toHaveBeenCalledTimes(path === "commissionDue.sendAgentReadyUnclaimedReminders" ? allowedReminderCalls : 0);
  expect(transport.toast.error).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AdminCommissions agent-ready view — real page and native controls", () => {
  it("defaults to all departures / oldest departure and exposes the exact independent native sort options", async () => {
    await mountReady();
    expect(departure().value).toBe("all");
    expect(Array.from(departure().options).map(option => option.value)).toEqual(["all", "passed", "upcoming", "unknown"]);
    expect(sort().value).toBe("departure-oldest");
    expect(Array.from(sort().options).map(option => option.value)).toEqual([
      "departure-oldest", "departure-newest", "supplier-oldest", "supplier-newest",
      "agent-az", "client-az", "commission-highest", "commission-lowest",
    ]);
    expect(ids()).toEqual([501, 506, 502, 503]);
    count(4, 4);
    expect(button("Reset view")).toBeTruthy();
    expect(container.textContent).toContain("Filters do not change reminder recipients: reminders cover all eligible unclaimed files.");
    expect(row(501).querySelector<HTMLAnchorElement>('a[href="/bookings/501"]')!.target).toBe("_blank");
    noMutations();
    onlyOriginalReads();
  });

  it.each([
    ["departure-oldest", [501, 506, 502, 503]],
    ["departure-newest", [503, 502, 506, 501]],
    ["supplier-oldest", [502, 503, 506, 501]],
    ["supplier-newest", [501, 506, 503, 502]],
    ["agent-az", [501, 506, 502, 503]],
    ["client-az", [502, 503, 506, 501]],
    ["commission-highest", [506, 501, 502, 503]],
    ["commission-lowest", [503, 502, 501, 506]],
  ] as const)("orders all rendered rows by %s, without lexicographic money sorting or transport writes", async (value, expected) => {
    const files = orderingFiles();
    const original = files.map(file => ({ ...file }));
    transport.data["commissionDue.agentReadyUnclaimed"] = files;
    await mountReady();
    await choose(sort(), value);
    expect(ids()).toEqual([...expected]);
    count(4, 4);
    expect(files).toEqual(original);
    noMutations();
    onlyOriginalReads();
  });

  it("classifies strictly earlier London calendar days as passed, leaving today/upcoming and missing/invalid dates separate", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [
      ready({ id: 601, departureDate: "2026-12-17T23:59:59.000Z" }),
      ready({ id: 602, departureDate: "2026-12-18T00:00:00.000Z" }),
      ready({ id: 603, departureDate: "2026-12-18T23:59:59.000Z" }),
      ready({ id: 604, departureDate: "2026-12-19" }),
      ready({ id: 605, departureDate: null, finalSupplierPaymentDate: null }),
      ready({ id: 606, departureDate: "not-a-date", finalSupplierPaymentDate: "invalid-supplier-date" }),
      ready({ id: 607, departureDate: new Date(Number.NaN), finalSupplierPaymentDate: new Date(Number.NaN) }),
    ];
    await mountReady();
    expect(row(601).textContent).toContain("Departure passed");
    for (const id of [602, 603, 604, 605, 606, 607]) expect(row(id).textContent).not.toContain("Departure passed");
    expect(text(row(601).cells[4])).toContain("17/12/2026");
    expect(text(row(602).cells[4])).toBe("18/12/2026");
    for (const id of [605, 606, 607]) {
      expect(text(row(id).cells[3])).toBe("—");
      expect(text(row(id).cells[4])).toBe("—");
    }
    await choose(departure(), "passed");
    expect(ids()).toEqual([601]);
    count(1, 7);
    await choose(departure(), "upcoming");
    expect(ids()).toEqual([602, 603, 604]);
    count(3, 7);
    await choose(departure(), "unknown");
    expect(new Set(ids())).toEqual(new Set([605, 606, 607]));
    count(3, 7);
    await choose(departure(), "all");
    count(7, 7);
    noMutations();
  });

  it("uses Europe/London rather than UTC at a BST midnight boundary, for both classification and date display", async () => {
    // UTC June 15, but London June 16. Both early and late June 15 departures are passed.
    vi.setSystemTime(new Date("2026-06-15T23:30:00.000Z"));
    transport.data["commissionDue.agentReadyUnclaimed"] = [
      ready({ id: 621, departureDate: "2026-06-15T00:00:00.000Z" }),
      ready({ id: 622, departureDate: "2026-06-15T22:59:59.000Z" }),
      ready({ id: 623, departureDate: "2026-06-15T23:00:00.000Z" }),
      ready({ id: 624, departureDate: "2026-06-16" }),
      ready({ id: 625, departureDate: null }),
    ];
    await mountReady();
    expect(text(row(623).cells[4])).toBe("16/06/2026");
    expect(row(623).textContent).not.toContain("Departure passed");
    await choose(departure(), "passed");
    expect(ids()).toEqual([621, 622]);
    count(2, 5);
    await choose(departure(), "upcoming");
    expect(new Set(ids())).toEqual(new Set([623, 624]));
    count(2, 5);
    await choose(departure(), "unknown");
    expect(ids()).toEqual([625]);
    noMutations();
  });

  it("refreshes the London calendar day on browser focus without adding queries, writes or reminders", async () => {
    vi.setSystemTime(new Date("2026-12-18T23:59:00.000Z"));
    transport.data["commissionDue.agentReadyUnclaimed"] = [ready({ id: 630, departureDate: "2026-12-18" })];
    await mountReady();
    expect(row(630).textContent).not.toContain("Departure passed");
    await choose(departure(), "passed");
    count(0, 1);
    vi.setSystemTime(new Date("2026-12-19T00:01:00.000Z"));
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(ids()).toEqual([630]);
    expect(row(630).textContent).toContain("Departure passed");
    count(1, 1);
    noMutations();
    onlyOriginalReads();
  });

  it("places unknown date/money values after known values in either direction without throwing", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [...unknownFiles(), ...orderingFiles(),
      ready({ id: 507, departureDate: "", finalSupplierPaymentDate: "", expectedCommission: "Infinity" })];
    await mountReady();
    for (const value of ["departure-oldest", "departure-newest", "supplier-oldest", "supplier-newest", "commission-highest", "commission-lowest"]) {
      await choose(sort(), value);
      expect(new Set(ids().slice(0, 4))).toEqual(new Set([501, 502, 503, 506]));
      expect(new Set(ids().slice(4))).toEqual(new Set([504, 505, 507]));
      count(7, 7);
    }
    for (const id of [504, 505, 507]) {
      expect(text(row(id).cells[3])).toBe("—");
      expect(text(row(id).cells[4])).toBe("—");
      expect(text(row(id).cells[5])).toBe("—");
      expect(row(id).textContent).not.toContain("Departure passed");
    }
    noMutations();
  });

  it("keeps equal-key row ordering deterministic across repeated sort/filter/reset interactions without mutating query data", async () => {
    const files = [903, 901, 902].map(id => ready({ id, clientName: "Identical Synthetic Client" }));
    const originalIds = files.map(file => file.id);
    transport.data["commissionDue.agentReadyUnclaimed"] = files;
    await mountReady();
    const defaults = ids();
    expect(defaults).toEqual(originalIds);
    for (const value of Array.from(sort().options).map(option => option.value)) {
      await choose(sort(), value);
      const firstOrder = ids();
      expect(firstOrder).toEqual(originalIds);
      await choose(departure(), "unknown");
      count(0, 3);
      await choose(departure(), "all");
      expect(ids()).toEqual(firstOrder);
      await choose(sort(), value === "client-az" ? "agent-az" : "client-az");
      await choose(sort(), value);
      expect(ids()).toEqual(firstOrder);
      expect(files.map(file => file.id)).toEqual(originalIds);
    }
    await click(button("Reset view"));
    expect(ids()).toEqual(defaults);
    noMutations();
    onlyOriginalReads();
  });

  it.each([
    ["client", "  synthetic client needle  "], ["PTS", "  pts-only-needle  "],
    ["Topdog", "  td-only-needle  "], ["booking ID", "710"],
    ["agent name", "synthetic agent needle"], ["agent email", "needle.agent@example.test"],
  ])("combines global %s search with the real agent and departure controls", async (_field, query) => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [ready(),
      ready({ id: 711, agentId: 22, agentName: "Other Synthetic Agent", agentEmail: "other@example.test", clientName: "Other Synthetic Client", ptsRef: "PTS-OTHER", topdogRef: "TD-OTHER" }),
      ready({ id: 712, agentId: 23, agentName: "Upcoming Synthetic Agent", agentEmail: "upcoming@example.test", clientName: "Upcoming Synthetic Client", ptsRef: "PTS-UPCOMING", topdogRef: "TD-UPCOMING", departureDate: "2026-12-19" })];
    await mountReady();
    await input(search(), query);
    expect(ids()).toEqual([710]);
    count(1, 3);
    await choose(agent(), "21");
    await choose(departure(), "passed");
    expect(ids()).toEqual([710]);
    await choose(agent(), "22");
    count(0, 3);
    expect(ids()).toEqual([]);
    await choose(agent(), "all");
    await choose(departure(), "upcoming");
    count(0, 3);
    await choose(departure(), "passed");
    expect(ids()).toEqual([710]);
    noMutations();
    onlyOriginalReads();
  });

  it("Reset view resets only local departure/sort; global Clear filters clears search/agent/departure but preserves sort", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [...orderingFiles(), ...unknownFiles()];
    await mountReady();
    await input(search(), "Zulu");
    await choose(agent(), "21");
    await choose(departure(), "passed");
    await choose(sort(), "commission-highest");
    count(1, 6);
    await click(button("Reset view"));
    expect(departure().value).toBe("all");
    expect(sort().value).toBe("departure-oldest");
    expect(search().value).toBe("Zulu");
    expect(agent().value).toBe("21");
    expect(ids()).toEqual([501]);
    count(1, 6);
    await choose(sort(), "departure-newest");
    await choose(departure(), "upcoming");
    count(0, 6);
    await click(button("Clear filters"));
    expect(search().value).toBe("");
    expect(agent().value).toBe("all");
    expect(departure().value).toBe("all");
    expect(sort().value).toBe("departure-newest");
    expect(ids().slice(0, 4)).toEqual([503, 502, 506, 501]);
    count(6, 6);
    await click(button("Reset view"));
    expect(sort().value).toBe("departure-oldest");
    count(6, 6);
    noMutations();
    onlyOriginalReads();
  });

  it("offers global Clear filters for a departure-only restriction and restores the full count without resetting sort", async () => {
    await mountReady();
    await choose(departure(), "passed");
    await choose(sort(), "supplier-newest");
    count(2, 4);
    await click(button("Clear filters"));
    expect(departure().value).toBe("all");
    expect(sort().value).toBe("supplier-newest");
    count(4, 4);
    noMutations();
  });

  it("renders/sorts/filters all 31 unclaimed rows beyond paid pagination, and does not reset the paid page for local controls", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = Array.from({ length: 31 }, (_, index) => ready({
      id: 900 + index, ptsRef: `PTS-FULL-${900 + index}`, topdogRef: `TD-FULL-${900 + index}`,
      clientName: `Synthetic Full Client ${index}`, expectedCommission: String(index * 10),
      departureDate: index === 30 ? "2026-12-19" : "2026-12-17",
    }));
    transport.data["commissionClaims.all"] = Array.from({ length: 26 }, (_, index) => claim({
      id: 1000 + index, status: "paid", paidAt: "2026-12-03", claimedAt: `2026-11-${String(index + 1).padStart(2, "0")}`,
    }));
    await mountReady();
    expect(rows()).toHaveLength(31);
    count(31, 31);
    expect(row(930)).toBeTruthy();
    await selectTab("Paid");
    expect(claimIds()).toHaveLength(20);
    await click(button("Next"));
    expect(claimIds()).toHaveLength(6);
    expect(container.textContent).toContain("Page 2 of 2");
    await selectTab("Agent-ready, unclaimed");
    await choose(sort(), "commission-highest");
    expect(ids()[0]).toBe(930);
    expect(rows()).toHaveLength(31);
    await choose(departure(), "upcoming");
    expect(ids()).toEqual([930]);
    count(1, 31);
    await selectTab("Paid");
    expect(claimIds()).toHaveLength(6);
    expect(container.textContent).toContain("Page 2 of 2");
    await selectTab("Agent-ready, unclaimed");
    await click(button("Reset view"));
    count(31, 31);
    await input(search(), "PTS-FULL-930");
    expect(ids()).toEqual([930]);
    count(1, 31);
    noMutations();
    onlyOriginalReads();
  });

  it("does not change claim queues, claim sort, selected IDs, contract/arrears holds or due/paid payment controls", async () => {
    transport.data["commissionClaims.all"] = [
      claim(), claim({ id: 82, claimedAt: "2026-12-01", inContractHold: true, inContract: true }),
      claim({ id: 83, claimedAt: "2026-12-03", membershipArrearsHold: true }),
      claim({ id: 84, status: "awaiting_payment" }),
      claim({ id: 85, status: "paid", paidAt: "2026-12-04", paidByName: "Synthetic Processor" }),
      claim({ id: 86, status: "top_up_required", topUpAmountPence: 1250 }),
      claim({ id: 87, status: "notice_hold", inContract: true, inContractHold: true }),
    ];
    await mountReady();
    await selectTab("Processing");
    const claimSort = Array.from(container.querySelectorAll<HTMLSelectElement>("select"))
      .find(select => Array.from(select.options).some(option => option.value === "newest"))!;
    expect(claimSort).toBeTruthy();
    await choose(claimSort, "newest");
    expect(claimIds()).toEqual([83, 81, 82]);
    const selectAll = container.querySelector<HTMLButtonElement>('table[aria-label="Commission claims"] thead [role="checkbox"]')!;
    await click(selectAll);
    expect(container.querySelector('tr[data-claim-id="81"] [role="checkbox"]')!.getAttribute("aria-checked")).toBe("true");
    for (const id of [82, 83]) expect(container.querySelector<HTMLButtonElement>(`tr[data-claim-id="${id}"] [role="checkbox"]`)!.disabled).toBe(true);
    expect(button("Process in PTS (1)")).toBeTruthy();
    await selectTab("Agent-ready, unclaimed");
    await choose(departure(), "unknown");
    await choose(sort(), "commission-lowest");
    count(0, 4);
    await selectTab("Processing");
    expect(claimIds()).toEqual([83, 81, 82]);
    expect(claimSort.value).toBe("newest");
    expect(container.querySelector('tr[data-claim-id="81"] [role="checkbox"]')!.getAttribute("aria-checked")).toBe("true");
    expect(button("Process in PTS (1)")).toBeTruthy();
    await selectTab("Due for Payment");
    expect(claimIds()).toEqual([84]);
    expect(container.querySelector('table[aria-label="Commission claims"] [role="checkbox"]')).toBeNull();
    await selectTab("Paid");
    expect(claimIds()).toEqual([85]);
    expect(container.querySelector('table[aria-label="Commission claims"] [role="checkbox"]')).toBeNull();
    await selectTab("Top-Up Required");
    expect(container.textContent).toContain("£12.50");
    await selectTab("Notice Period");
    expect(container.textContent).toContain("In Contract — Hold");
    expect(Array.from(container.querySelectorAll("button")).some(node => text(node) === "Release to Processing")).toBe(false);
    await selectTab("Agent-ready, unclaimed");
    await click(button("Reset view"));
    expect(claimSort.value).toBe("newest");
    expect(button("Process in PTS (1)")).toBeTruthy();
    noMutations();
    onlyOriginalReads();
  });

  it.each([
    ["loading", { isLoading: true, isPending: true }, "Loading agent-ready unclaimed files…"],
    ["error", { isError: true, error: new Error("Synthetic isolated query failure") }, "Could not load agent-ready unclaimed files. Refresh the page to try again."],
  ])("renders the dedicated %s query state instead of a misleading empty filtered list", async (_name, status, message) => {
    transport.data["commissionDue.agentReadyUnclaimed"] = undefined;
    transport.status["commissionDue.agentReadyUnclaimed"] = status as Record<string, unknown>;
    await mountReady();
    expect(container.textContent).toContain(message as string);
    expect(container.textContent).not.toContain("No agent-ready unclaimed files match the current filters.");
    expect(rows()).toHaveLength(0);
    expect(button("Send reminders to all agents").disabled).toBe(true);
    noMutations();
    onlyOriginalReads();
  });

  it("distinguishes a successful empty dataset from loading/error and disables reminders with no eligible recipients", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [];
    await mountReady();
    count(0, 0);
    expect(rows()).toHaveLength(0);
    expect(container.textContent).toContain("No agent-ready unclaimed files match the current filters.");
    expect(container.textContent).not.toContain("Loading agent-ready unclaimed files…");
    expect(container.textContent).not.toContain("Could not load agent-ready unclaimed files.");
    expect(button("Send reminders to all agents").disabled).toBe(true);
    await choose(departure(), "passed");
    await choose(sort(), "commission-highest");
    await click(button("Reset view"));
    count(0, 0);
    noMutations();
  });

  it("keeps recipients deduplicated from the UNFILTERED full dataset, requires explicit confirmation, and preserves the no-argument mutation", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [
      ready({ id: 710 }), ready({ id: 711 }),
      ready({ id: 712, agentId: 22, agentName: "Second Eligible Synthetic" }),
      ready({ id: 713, agentId: 23, agentName: "Inactive Synthetic", clientName: "Synthetic Inactive Client", departureDate: null, agentCanReceiveReminder: false }),
      ready({ id: 714, agentId: 24, agentName: "Suspended Synthetic", agentCanReceiveReminder: false }),
    ];
    await mountReady();
    await choose(agent(), "23");
    await choose(departure(), "unknown");
    await choose(sort(), "commission-highest");
    expect(ids()).toEqual([713]);
    count(1, 5);
    expect(button("Send reminders to all agents").disabled).toBe(false);
    await input(search(), "Synthetic absolutely no match");
    count(0, 5);
    expect(button("Send reminders to all agents").disabled).toBe(false);
    await click(button("Send reminders to all agents"));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(text(dialog)).toContain("Send commission claim reminders?");
    expect(text(dialog)).toContain("one consolidated email to each of 2 agents");
    expect(text(dialog)).toContain("The list is checked again at send time");
    expect(text(dialog)).toContain("bookings already claimed will not be included");
    expect(text(dialog)).toContain("historic imports can be incorrect");
    expect(button("Send 2 reminders", dialog).disabled).toBe(false);
    noMutations();
    await click(button("Cancel", dialog));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    noMutations();
    await click(button("Send reminders to all agents"));
    noMutations();
    // This is a no-op spy, not an email or backend call. Only the confirmation may invoke it.
    allowedReminderCalls = 1;
    await click(button("Send 2 reminders", document));
    expect(transport.mutations["commissionDue.sendAgentReadyUnclaimedReminders"].mock.calls).toEqual([[]]);
    expect(transport.mutations["commissionClaims.sendTopUpReminders"]).not.toHaveBeenCalled();
    count(0, 5);
    onlyOriginalReads();
  });

  it("counts a duplicated eligible agent once with singular confirmation and never counts ineligible agents", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [ready({ id: 710 }), ready({ id: 711 }),
      ready({ id: 712, agentId: 22, agentCanReceiveReminder: false })];
    await mountReady();
    await choose(departure(), "upcoming");
    count(0, 3);
    await click(button("Send reminders to all agents"));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(text(dialog)).toContain("one consolidated email to each of 1 agent");
    expect(button("Send 1 reminder", dialog)).toBeTruthy();
    await click(button("Cancel", dialog));
    noMutations();
  });

  it("leaves ineligible files visible for audit but disables reminders when the full dataset contains no eligible agent", async () => {
    transport.data["commissionDue.agentReadyUnclaimed"] = [ready({ agentCanReceiveReminder: false })];
    await mountReady();
    count(1, 1);
    expect(ids()).toEqual([710]);
    expect(button("Send reminders to all agents").disabled).toBe(true);
    await choose(departure(), "passed");
    await choose(sort(), "supplier-newest");
    await click(button("Reset view"));
    expect(button("Send reminders to all agents").disabled).toBe(true);
    noMutations();
  });
});
