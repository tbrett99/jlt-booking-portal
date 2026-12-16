// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
  reads: vi.fn(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  network: vi.fn(() => { throw new Error("Network forbidden in Commission Management annotation tests"); }),
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));
// The actual page, router, business helpers, native details and UI primitives are mounted.
vi.mock("sonner", () => ({ toast: transport.toast }));
vi.mock("@/lib/trpc", () => {
  const cache = new Map<string, unknown>();
  const branch = (path = ""): any => {
    if (cache.has(path)) return cache.get(path);
    const node = new Proxy({}, { get(_target, property: string) {
      if (property === "useUtils") return () => branch();
      if (property === "useQuery") return (input?: unknown, options?: unknown) => {
        transport.reads(path, input, options);
        return { data: transport.data[path], isLoading: false, isFetching: false, error: null };
      };
      if (property === "useMutation") return () => {
        transport.mutations[path] ??= vi.fn();
        return { mutate: transport.mutations[path], isPending: false };
      };
      if (["invalidate", "cancel", "setData"].includes(property)) return vi.fn();
      if (property === "getData") return () => transport.data[path];
      return branch(path ? `${path}.${property}` : property);
    } });
    cache.set(path, node);
    return node;
  };
  return { trpc: branch() };
});

import AdminCommissions from "./AdminCommissions";

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  currency: "GBP", grossBookingValue: "4000.00", totalNetCost: "3000.00", netCostSubtotal: "3000.00",
  netCostStatus: "complete", missingNetCostProducts: 0, grossMargin: "1000.00", marginPct: "25.00",
  expectedCommission: "250.00", financialSnapshotAt: "2026-12-01T10:00:00.000Z", ...overrides,
});
const claim = (overrides: Record<string, unknown> = {}) => ({
  id: 81, bookingId: 181, agentId: 21,
  agentName: "Alex Example Fictional Travel Planning and Bespoke Holidays",
  agentEmail: "alex.fictional.long.agent.address@example.test",
  status: "processing", claimedAt: "2026-12-02T10:00:00.000Z", paidAt: null, paidByName: null,
  bookingType: "package", vatAmount: "12.50", bookingCompleteConfirmed: true, hasKeyTransferSupplier: true,
  bankAccountName: "Fictional Travel Account", bankSortCode: "00-00-00", bankAccountNumber: "00000000",
  booking: { clientName: "Fictional Morgan Family Extended Anniversary Journey", ptsRef: "PTS-FICTIONAL-181",
    topdogRef: "TD-FICTIONAL-181", departureDate: "2026-11-20T12:00:00.000Z", expectedCommission: 250,
    orbitFinancialSnapshot: snapshot() }, ...overrides,
});
let container: HTMLDivElement;
let root: Root;
const button = (text: string, scope: ParentNode = container) => {
  const result = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === text);
  expect(result, `button: ${text}`).toBeTruthy();
  return result!;
};
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function mount() { await act(async () => root.render(<AdminCommissions />)); }
async function selectTab(label: string) {
  const tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(node => node.textContent?.trim().startsWith(label))!;
  expect(tab).toBeTruthy();
  await act(async () => {
    tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    tab.click();
  });
  expect(tab.getAttribute("aria-selected")).toBe("true");
}
async function input(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  await act(async () => element.dispatchEvent(new Event("input", { bubbles: true })));
}
const primary = (id = 81) => container.querySelector<HTMLTableRowElement>(`tr[data-claim-id="${id}"]`)!;
const details = (id = 81) => primary(id).nextElementSibling!.querySelector<HTMLDetailsElement>("details")!;
const noMutations = () => expect(Object.values(transport.mutations).every(mutation => mutation.mock.calls.length === 0)).toBe(true);

beforeEach(() => {
  vi.clearAllMocks();
  transport.mutations = {};
  transport.data = { "commissionClaims.all": [claim()], "commissionDue.agentReadyUnclaimed": [], "commissionClaims.previewVatFromCsv": [] };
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Commission Management annotation correction — actual mounted page", () => {
  it("uses six primary fields plus selection instead of the stretched financial/metadata columns, retaining full-width responsive hooks", async () => {
    await mount();
    const table = container.querySelector<HTMLTableElement>('table[aria-label="Commission claims"]')!;
    expect(table.className).toContain("w-full");
    expect(table.className).toContain("table-fixed");
    expect(table.className).not.toContain("min-w-[48rem]");
    expect(container.querySelector(".portal-commissions-page")).toBeTruthy();
    expect(Array.from(table.querySelectorAll("thead th")).slice(1).map(node => node.textContent)).toEqual([
      "Client / PTS Ref", "Agent", "Departure", "Expected Comm. / VAT", "Status", "Actions",
    ]);
    expect(primary().cells).toHaveLength(7);
    expect(Array.from(primary().cells).slice(1).map(node => node.dataset.label)).toEqual([
      "Client / PTS Ref", "Agent", "Departure", "Expected Comm. / VAT", "Status", "Actions",
    ]);
    for (const value of ["Fictional Morgan Family Extended Anniversary Journey", "PTS-FICTIONAL-181",
      "Alex Example Fictional Travel Planning and Bespoke Holidays", "alex.fictional.long.agent.address@example.test", "20/11/2026", "£250.00", "Processing", "Check PTS suppliers"])
      expect(primary().textContent).toContain(value);
    expect(details().open).toBe(false);
    expect(primary().querySelectorAll("details button")).toHaveLength(0);
    expect(primary().querySelectorAll("button")).toHaveLength(5); // checkbox, copy ref, View, Process, Delete
    expect(details().closest("td")!.getAttribute("colspan")).toBe("7");
    expect(transport.reads.mock.calls.map(([path]) => path)).toEqual([
      // The original CSV preview effect sets preview rows once on mount, causing a second render.
      "commissionClaims.previewVatFromCsv", "commissionClaims.all", "commissionDue.agentReadyUnclaimed",
      "commissionClaims.previewVatFromCsv", "commissionClaims.all", "commissionDue.agentReadyUnclaimed",
    ]);
    noMutations();
  });

  it("expands secondary fields within the same claim, keeps manual Orbit figures and supplier declarations, and does not fetch per row", async () => {
    await mount();
    const readsBeforeDisclosure = transport.reads.mock.calls.length;
    expect(readsBeforeDisclosure).toBe(6);
    const disclosure = details();
    const summary = disclosure.querySelector("summary")!;
    expect(summary.getAttribute("aria-label")).toBe("Details for Fictional Morgan Family Extended Anniversary Journey");
    await click(summary);
    expect(disclosure.open).toBe(true);
    const financial = disclosure.querySelector('[aria-label="Orbit financials"]')!;
    for (const value of ["Gross booking:", "£4,000.00", "Orbit total net:", "£3,000.00", "Margin:", "£1,000.00", "25.00%", "Orbit expected:", "£250.00", "Orbit updated", "Compare the complete net total to PTS manually."])
      expect(financial.textContent).toContain(value);
    expect(financial.textContent).not.toContain("PTS matched");
    expect(disclosure.querySelector('[aria-label="Processing metadata"]')!.textContent).toContain("package");
    expect(disclosure.querySelector('[aria-label="Processing metadata"]')!.textContent).toContain("02/12/2026");
    expect(disclosure.querySelector('[aria-label="Supplier details"]')!.textContent).toContain("Suntransfers / Transferz / Holiday Extras");
    await click(summary);
    expect(disclosure.open).toBe(false);
    expect(transport.reads).toHaveBeenCalledTimes(readsBeforeDisclosure);
    noMutations();
  });

  it("keeps pending financial warnings, supplier cautions, notice holds and membership arrears visible while details are closed", async () => {
    transport.data["commissionClaims.all"] = [claim({
      inContract: true, inContractHold: true, membershipArrearsHold: true, membershipFailureCount: 2,
      membershipLastFailedAt: "2026-12-01T10:00:00.000Z", hasOutstandingRefund: true,
      hasOutstandingAmendment: true, hasOutstandingReimbursement: true,
      booking: { ...claim().booking, orbitFinancialSnapshot: snapshot({ netCostStatus: "incomplete", totalNetCost: null, netCostSubtotal: "1800.00", missingNetCostProducts: 2 }) },
    }), claim({ id: 82, bookingId: 182, booking: { ...claim().booking, clientName: "Fictional unavailable family", orbitFinancialSnapshot: snapshot({ netCostStatus: "unavailable" }) } }),
    claim({ id: 83, bookingId: 183, booking: { ...claim().booking, clientName: "Fictional snapshot-pending family", orbitFinancialSnapshot: null } })];
    await mount();
    for (const warning of ["Refund Pending", "Amendment Pending", "Reimbursement Pending", "In Contract — Hold", "Membership arrears — Hold (2)", "Net cost incomplete — 2 active products missing", "Do not use this as the full PTS comparison figure.", "Check PTS suppliers"])
      expect(primary().textContent).toContain(warning);
    expect(primary(82).textContent).toContain("Financial snapshot unavailable");
    expect(primary(83).textContent).toContain("Awaiting financial snapshot");
    expect(details().open).toBe(false);
    expect(transport.reads).toHaveBeenCalledTimes(6); // Three rows retain the same page-level reads as one row.
    expect((primary().querySelector('[role="checkbox"]') as HTMLButtonElement).disabled).toBe(true);
    expect(button("Process in PTS", primary()).disabled).toBe(true);
    await click(details().querySelector("summary")!);
    expect(details().textContent).toContain("Subtotal:");
    expect(details().textContent).toContain("£1,800.00");
    expect(details().textContent).not.toContain("Orbit total net:");
    noMutations();
  });

  it("retains VAT number constraints, input identity and focus across edits, and exact zero/clear mutation payloads", async () => {
    await mount();
    const vat = primary().querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(vat.getAttribute("aria-label")).toBe("VAT for Fictional Morgan Family Extended Anniversary Journey");
    expect([vat.min, vat.step, vat.placeholder, vat.value]).toEqual(["0", "0.01", "0.00", "12.50"]);
    vat.focus();
    await input(vat, "0");
    expect(primary().querySelector('input[type="number"]')).toBe(vat);
    expect(document.activeElement).toBe(vat);
    expect(vat.value).toBe("0");
    await act(async () => vat.blur());
    expect(transport.mutations["commissionClaims.updateVat"]).toHaveBeenLastCalledWith({ claimId: 81, vatAmount: 0 });
    vat.focus();
    await input(vat, "");
    await act(async () => vat.blur());
    expect(transport.mutations["commissionClaims.updateVat"]).toHaveBeenLastCalledWith({ claimId: 81, vatAmount: null });
    expect(transport.mutations["commissionClaims.updateVat"]).toHaveBeenCalledTimes(2);
    expect(transport.mutations["commissionClaims.markPaid"]).not.toHaveBeenCalled();
  });

  it("preserves select-all exclusions and original bulk/per-row PTS callbacks without hiding controls in details", async () => {
    transport.data["commissionClaims.all"] = [claim(), claim({ id: 82, inContractHold: true }), claim({ id: 83, membershipArrearsHold: true })];
    await mount();
    const selectAll = container.querySelector<HTMLButtonElement>('thead [role="checkbox"]')!;
    await click(selectAll);
    expect(selectAll.getAttribute("aria-checked")).toBe("true");
    expect(primary().querySelector('[role="checkbox"]')!.getAttribute("aria-checked")).toBe("true");
    for (const id of [82, 83]) expect(primary(id).querySelector('[role="checkbox"]')!.getAttribute("aria-checked")).toBe("false");
    await click(button("Process in PTS (1)"));
    expect(transport.mutations["commissionClaims.markPaid"]).toHaveBeenLastCalledWith({ claimIds: [81] });
    await click(selectAll);
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
    expect(Array.from(container.querySelectorAll("button")).some(node => node.textContent === "Process in PTS (1)")).toBe(false);
    await click(button("Process in PTS", primary()));
    expect(transport.mutations["commissionClaims.markPaid"]).toHaveBeenLastCalledWith({ claimIds: [81] });
    expect(transport.mutations["commissionClaims.markPaid"]).toHaveBeenCalledTimes(2);
    expect(details().open).toBe(false);
  });

  it("preserves booking navigation and deletion confirmation as direct primary actions with unchanged claim IDs", async () => {
    await mount();
    await click(button("View", primary()));
    expect(window.location.pathname).toBe("/bookings/181");
    const remove = primary().querySelector<HTMLButtonElement>('button[aria-label="Delete commission claim for Fictional Morgan Family Extended Anniversary Journey"]')!;
    expect(remove).toBeTruthy();
    expect(remove.closest("details")).toBeNull();
    await click(remove);
    expect(document.body.textContent).toContain("Delete Commission Claim");
    noMutations();
    await click(button("Delete", document));
    expect(transport.mutations["commissionClaims.deleteClaim"]).toHaveBeenCalledWith({ claimId: 81 });
  });

  it("retains paid processing dates/by metadata, receipt status, zero expected commission and all CSV bank/financial fields", async () => {
    transport.data["commissionClaims.all"] = [claim({ status: "paid", paidAt: "2026-12-03T10:00:00.000Z", paidByName: "Fictional Pat Processor",
      agentPaymentReceivedAt: "2026-12-04T10:00:00.000Z", booking: { ...claim().booking, expectedCommission: 0 } })];
    let exported: Blob | undefined;
    const create = vi.spyOn(URL, "createObjectURL").mockImplementation(blob => { exported = blob as Blob; return "blob:fictional-commission"; });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await mount();
    await selectTab("Paid");
    expect(primary().cells).toHaveLength(6);
    expect(primary().querySelector('[role="checkbox"]')).toBeNull();
    expect(primary().textContent).toContain("£0.00");
    expect(primary().textContent).toContain("Payment received");
    expect(primary().textContent).toContain("Agent confirmed 04/12/2026");
    expect(details().closest("td")!.getAttribute("colspan")).toBe("6");
    await click(details().querySelector("summary")!);
    const metadata = details().querySelector('[aria-label="Processing metadata"]')!;
    for (const value of ["Type", "package", "Claimed On", "02/12/2026", "Processed On", "03/12/2026", "Processed By", "Fictional Pat Processor"]) expect(metadata.textContent).toContain(value);
    expect(Array.from(primary().querySelectorAll("button")).some(node => node.textContent === "Process in PTS")).toBe(false);
    await click(button("Export CSV"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:fictional-commission");
    const csv = await exported!.text();
    for (const value of ["Bank Account Name", "Sort Code", "Account Number", "Fictional Travel Account", "00-00-00", "00000000", "Expected Commission (£)", "VAT (£)", '"0.00"', '"12.50"', '"package"', '"03/12/2026"', '"Fictional Pat Processor"', '"Paid"']) expect(csv).toContain(value);
    noMutations();
  });

  it("keeps no-declared and historic supplier distinctions plus empty-state column spans", async () => {
    transport.data["commissionClaims.all"] = [claim({ hasKeyTransferSupplier: false }), claim({ id: 82, hasKeyTransferSupplier: false, bookingCompleteConfirmed: false })];
    await mount();
    expect(details().querySelector('[aria-label="Supplier details"]')!.textContent).toContain("No declared");
    expect(details(82).querySelector('[aria-label="Supplier details"]')!.textContent).toContain("Historic claim");
    await selectTab("Due for Payment");
    const cell = container.querySelector('table[aria-label="Commission claims"] tbody td')!;
    expect(cell.textContent).toContain("No records found.");
    expect(cell.getAttribute("colspan")).toBe("6");
    noMutations();
  });
});
