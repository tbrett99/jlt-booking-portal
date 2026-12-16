// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMonths, format, startOfMonth } from "date-fns";

const mock = vi.hoisted(() => ({
  empty: [] as unknown[],
  data: {} as Record<string, unknown>,
  calls: [] as { path: string; input: unknown }[],
  mutations: [] as { path: string; input: unknown }[],
  invalidations: [] as string[],
  handlers: {} as Record<string, any>,
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn(), warning: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: mock.toast }));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useSearch: () => "",
  useLocation: () => ["/commissions", vi.fn()],
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate") return vi.fn(async () => { mock.invalidations.push(path); });
      if (key === "refetch" || key === "cancel" || key === "setData") return vi.fn(async () => undefined);
      if (key === "getData") return () => mock.data[path];
      if (key === "useQuery") return (input: unknown) => {
        mock.calls.push({ path, input });
        return { data: Object.hasOwn(mock.data, path) ? mock.data[path] : mock.empty, isLoading: false, isFetching: false, isError: false, refetch: vi.fn() };
      };
      if (key === "useMutation") return (handlers: any) => {
        mock.handlers[path] = handlers;
        return { isPending: false, mutate: (input: unknown) => mock.mutations.push({ path, input }) };
      };
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});

import AgentCommissions from "./AgentCommissions";
import CommissionTimeline from "./CommissionTimeline";
import AdminCommissions from "../admin/AdminCommissions";
import RemittanceManagement from "../admin/RemittanceManagement";
import AdminReimbursements from "../admin/AdminReimbursements";
import { ReimbursementAwaitingAgentDialog } from "@/components/ReimbursementAwaitingAgentDialog";

let container: HTMLDivElement;
let root: Root;
const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
const button = (label: string) => buttons().find(item => item.textContent?.trim() === label)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function render(element: React.ReactElement) { await act(async () => root.render(element)); }
async function input(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
  await act(async () => element.dispatchEvent(new Event("input", { bubbles: true })));
}
function tab(label: string) {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(item => item.textContent?.trim().startsWith(label))!;
}
async function selectTab(label: string) {
  const target = tab(label);
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    target.click();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in commissions layout tests"); }));
  mock.data = {};
  mock.calls = [];
  mock.mutations = [];
  mock.invalidations = [];
  mock.handlers = {};
  vi.clearAllMocks();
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

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: 41, clientName: "Ready family", departureDate: new Date(), currentStage: "Commission Claimable", expectedCommission: 125.5, claim: null, ...overrides,
});

const payoutInvalidations = [
  "remittance.getBatches", "remittance.getJaninesView", "remittance.getAgentView",
  "remittance.getNeedsReview", "remittance.getPushedLines", "remittance.getMyRemittances",
  "commissionClaims.all", "commissionClaims.myCommissions", "commissionClaims.myTimeline",
  "bookings.byId", "bookings.all", "bookings.pipelineHistory",
];
function remittanceFixtures() {
  mock.data["remittance.getBatches"] = [{ id: 7, name: "Fictional paid batch", weekOf: "2026-12-14", totalRemittance: "500.00", totalLines: 2, matchedLines: 1, unmatchedLines: 1, pushedToAgentsAt: null }];
  mock.data["remittance.getAgentView"] = [{ agentName: "Fictional Agent", agentEmail: "agent@example.test", totalRemit80: "400.00", lines: [{ id: 31, clientName: "Fictional family", ptsRef: "PTS-31", remit80: "400.00", pushedToAgent: false }] }];
}
async function chooseBatch() {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Select remittance batch"]')!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.includes("Fictional paid batch"))!;
  expect(option).toBeTruthy();
  await click(option);
}
async function succeed(path: string, data: unknown, input: unknown = {}) {
  await act(async () => { await mock.handlers[path].onSuccess?.(data, input); mock.handlers[path].onSettled?.(); });
}

describe("commissions layout correction", () => {
  it("puts financial summaries and real claim work ahead of the explainer, retains all seven tabs and one copy of each original read", async () => {
    mock.data["commissionClaims.myCommissions"] = [booking(), booking({ id: 42, clientName: "Amount unknown", currentStage: "Added to PTS", expectedCommission: null })];
    await render(<AgentCommissions />);
    const queue = container.querySelector('[aria-labelledby="commission-claims-heading"]')!;
    const rail = container.querySelector('aside[aria-label="Commission context"]')!;
    expect(queue.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const summary = Array.from(container.querySelectorAll("p")).find(p => p.textContent === "Total Paid")!;
    expect(summary.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(7);
    expect(queue.textContent).toContain("Ready family");
    expect(rail.textContent).toContain("Amount unknown");
    expect(rail.textContent).toContain("seven full days");
    expect(mock.calls.map(call => call.path)).toEqual([
      "commissionClaims.myCommissions", "remittance.getMyRemittances", "commissionClaims.myTimeline",
    ]);
  });

  it("keeps completion and supplier declarations as the gate to step two and submits a genuine zero-commission claim", async () => {
    mock.data["commissionClaims.myCommissions"] = [booking({ expectedCommission: 0 })];
    await render(<AgentCommissions />);
    await click(button("Claim Commission"));
    expect(document.body.textContent).toContain("amendments cannot be made to that file");
    const next = button("Continue to claim details");
    expect(next.disabled).toBe(true);
    await click(document.getElementById("booking-complete-confirmation")!);
    expect(next.disabled).toBe(true);
    await click(document.getElementById("key-supplier-no")!);
    expect(next.disabled).toBe(false);
    await click(next);
    expect((document.getElementById("gross-amount") as HTMLInputElement).value).toBe("0.00");
    await click(button("Submit Claim"));
    expect(mock.mutations).toEqual([{ path: "commissionClaims.claim", input: {
      bookingId: 41, bookingType: "other", grossAmount: 0, bookingCompleteConfirmed: true, hasKeyTransferSupplier: false,
    } }]);
  });

  it("retains the too-early departure lock and receipt confirmation's exact payload", async () => {
    mock.data["commissionClaims.myCommissions"] = [
      booking({ departureDate: addMonths(new Date(), 6) }),
      booking({ id: 43, clientName: "Payment family", claim: { id: 99, status: "awaiting_payment", claimedAt: new Date(), paidAt: null } }),
    ];
    await render(<AgentCommissions />);
    expect(button("Claim Commission")).toBeUndefined();
    expect(container.textContent).toContain("Not yet claimable");
    await selectTab("Awaiting Payment");
    expect(container.textContent).toContain("Once the money reaches your account");
    await click(button("Confirm payment received"));
    expect(mock.mutations).toEqual([{ path: "commissionClaims.markAgentPaid", input: { claimIds: [99] } }]);
    await succeed("commissionClaims.markAgentPaid", { updatedCount: 1 });
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations.filter(path => !path.startsWith("remittance."))));
  });

  it("renders every month as an immediately readable agenda; optional calendar filtering keeps its original date semantics", async () => {
    const upcomingMonth = addMonths(startOfMonth(new Date()), 1);
    const firstDate = new Date(upcomingMonth); firstDate.setDate(12);
    const secondDate = new Date(upcomingMonth); secondDate.setDate(20);
    const pastDate = new Date(); pastDate.setDate(pastDate.getDate() - 2);
    mock.data["commissionClaims.myTimeline"] = [
      { ...booking(), id: 1, clientName: "Past family", finalSupplierPaymentDate: pastDate, ptsRef: "PTS-1", claimStatus: null },
      { ...booking(), id: 2, clientName: "January family", finalSupplierPaymentDate: firstDate, ptsRef: "PTS-2", claimStatus: null },
      { ...booking(), id: 3, clientName: "Second family", finalSupplierPaymentDate: secondDate, ptsRef: "PTS-3", claimStatus: null },
    ];
    await render(<CommissionTimeline />);
    const agenda = container.querySelector('[aria-label="Commission review agenda"]')!;
    expect(agenda.textContent).toContain("Past family");
    expect(agenda.textContent).toContain("January family");
    expect(agenda.textContent).toContain("Second family");
    const month = container.querySelector(`section[aria-label="${format(upcomingMonth, "MMMM yyyy")}"]`)!;
    await click(Array.from(month.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.includes("Show calendar"))!);
    await click(Array.from(month.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === "12")!);
    expect(month.textContent).toContain("January family");
    expect(month.textContent).not.toContain("Second family");
    await click(button("clear filter"));
    expect(month.textContent).toContain("Second family");
    expect(mock.calls.every(call => call.path === "commissionClaims.myTimeline")).toBe(true);
    const guidance = container.querySelector('section[aria-label="Timeline guidance"]')!;
    expect(guidance.textContent).toContain("guide only");
    expect(guidance.compareDocumentPosition(agenda) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps admin filtering in the working queue and VAT/PTS processing tools in their own rail", async () => {
    await render(<AdminCommissions />);
    expect(container.querySelector('[aria-label="Commission working queue"] input[aria-label="Search commission work by client, agent or reference"]')).toBeTruthy();
    const rail = container.querySelector('section[aria-label="Commission processing tools"]')!;
    expect(rail.compareDocumentPosition(container.querySelector('[aria-label="Commission working queue"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rail.textContent).toContain("Import VAT from CSV");
    expect(rail.textContent).toContain("agent receipt confirmation is optional and separate");
  });

  it("keeps remittance working views separate from the single batch selection/payment-run context", async () => {
    await render(<RemittanceManagement />);
    expect(container.querySelector('[aria-label="Remittance working views"] [role="tablist"]')).toBeTruthy();
    expect(container.querySelectorAll('section[aria-label="Remittance batch context"]')).toHaveLength(1);
    expect(container.querySelector('section[aria-label="Remittance batch context"]')?.textContent).toContain("become Paid without agent acknowledgement");
    expect(button("Confirm payment & push to agents").disabled).toBe(true);
    expect(container.querySelector('section[aria-label="Remittance batch context"]')!.compareDocumentPosition(container.querySelector('[aria-label="Remittance working views"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button("Process payment run")).toBeUndefined();
  });

  it("preserves unavailable reimbursement handling with no retained records/counts/export", async () => {
    mock.data["reimbursements.list"] = null;
    await render(<AdminReimbursements />);
    expect(container.textContent).toContain("Reimbursements unavailable");
    expect(container.querySelector("table")).toBeNull();
    expect(button("Export CSV").disabled).toBe(true);
    expect(container.querySelector('section[aria-label="Reimbursement status and scope"]')).toBeTruthy();
  });

  it("retains the request dialog's required note/follow-up gate and exact submission shape", async () => {
    const submit = vi.fn();
    await render(<ReimbursementAwaitingAgentDialog open target={{ id: 1, clientName: "Family", supplierName: "Supplier" }} onClose={vi.fn()} onSubmit={submit} />);
    const send = button("Send request & set Awaiting agent");
    expect(send.disabled).toBe(true);
    const note = document.getElementById("reimbursement-chase-note") as HTMLTextAreaElement;
    expect(note.maxLength).toBe(3000);
    await input(note, "  Please upload evidence  ");
    expect(send.disabled).toBe(false);
    await click(send);
    expect(submit).toHaveBeenCalledWith({ note: "Please upload evidence", nextFollowUpAt: expect.any(Date) });
  });
  it("requires the selected-batch staff confirmation and never mutates on opening or cancelling from either visible action", async () => {
    remittanceFixtures();
    await render(<RemittanceManagement />);
    await chooseBatch();
    expect(button("Process payment run")).toBeUndefined();
    await click(button("Confirm payment & push to agents"));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("payment to the agents has already been made");
    expect(dialog.textContent).toContain("matched eligible existing claims Paid");
    expect(dialog.textContent).toContain("No bank transfer is executed");
    expect(dialog.textContent).toContain("Skipped unresolved or held claims remain unpaid");
    expect(mock.mutations).toEqual([]);
    await click(button("Cancel"));
    await selectTab("Agent View");
    await click(button("Push to Agents (1)"));
    expect(mock.mutations).toEqual([]);
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(node => node.textContent?.trim() === "Confirm payment & push to agents")!;
    await click(confirm);
    await click(confirm);
    expect(mock.mutations).toEqual([{ path: "remittance.pushToAgents", input: { batchId: 7 } }]);
  });

  it("reports actual paid/already-paid/skipped counts and reasons, refreshes all related caches, and never reports success for an error", async () => {
    remittanceFixtures();
    await render(<RemittanceManagement />);
    await chooseBatch();
    await click(button("Confirm payment & push to agents"));
    await succeed("remittance.pushToAgents", { pushed: 3, paidCount: 1, alreadyPaidCount: 1, skippedCount: 1, skipped: [{ lineId: 33, reason: "Membership arrears hold" }] });
    expect(mock.toast.warning).toHaveBeenCalledWith(expect.stringContaining("3 lines pushed; 1 claims marked Paid; 1 already Paid; 1 skipped"), { description: "Line 33: Membership arrears hold" });
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations));
    mock.invalidations = [];
    await succeed("remittance.pushToAgents", { pushed: 2, paidCount: 2, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(mock.toast.success).toHaveBeenCalledWith(expect.stringContaining("2 claims marked Paid"));
    vi.clearAllMocks(); mock.invalidations = [];
    await act(async () => mock.handlers["remittance.pushToAgents"].onError({ message: "Rejected" }));
    expect(mock.toast.error).toHaveBeenCalledWith("Payment confirmation failed: Rejected");
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(mock.invalidations).toEqual([]);
    await succeed("remittance.pushToAgents", { pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(mock.toast.message).toHaveBeenCalledWith(expect.stringContaining("0 claims marked Paid"));
    expect(mock.toast.success).not.toHaveBeenCalled();
  });

  it("upload reports review counts and refreshes caches without opening or performing payment confirmation", async () => {
    remittanceFixtures();
    await render(<RemittanceManagement />);
    await click(button("Upload Remittance"));
    expect(mock.mutations).toEqual([]);
    await succeed("remittance.uploadBatch", { batchId: 7, totalLines: 4, matchedCount: 3, unmatchedCount: 1, processingFlagCount: 2 });
    expect(mock.toast.success).toHaveBeenCalledWith(expect.stringContaining("2 need review. Uploading does not confirm payment"));
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations));
    expect(mock.mutations).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button("Confirm payment & push to agents").disabled).toBe(true);
  });

  it("manual matching reports review counts and approval is PTS preparation only with original payloads and cache refresh", async () => {
    remittanceFixtures();
    mock.data["remittance.getJaninesView"] = [{ id: 31, clientName: "Unmatched family", ptsRef: "PTS-31", isMatched: false }];
    mock.data["bookings.quickSearch"] = [{ id: 41, clientName: "Matching family", ptsRef: "PTS-41" }];
    mock.data["remittance.getNeedsReview"] = [{ id: 32, clientName: "Review family", ptsRef: "PTS-32", claim: { status: "processing" } }];
    await render(<RemittanceManagement />);
    await selectTab("Unmatched");
    await click(button("Match"));
    expect(mock.mutations).toEqual([]);
    await input(document.querySelector<HTMLInputElement>('[aria-label="Search bookings to match remittance"]')!, "PTS-41");
    await click(Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"] p')).find(node => node.textContent === "Matching family")!);
    expect(mock.mutations).toEqual([{ path: "remittance.matchLine", input: { lineId: 31, bookingId: 41 } }]);
    await succeed("remittance.matchLine", { ok: true, needsReview: true });
    expect(mock.toast.success).toHaveBeenCalledWith(expect.stringContaining("1 claim needs review"));
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations));
    mock.invalidations = [];
    await selectTab("Needs Review");
    expect(container.textContent).toContain("Approve moves the claim to Awaiting Payment");
    expect(container.textContent).not.toContain("advance the commission claim to Paid");
    await click(button("Approve"));
    expect(mock.mutations.at(-1)).toEqual({ path: "remittance.approveProcessingClaim", input: { lineId: 32 } });
    await succeed("remittance.approveProcessingClaim", { ok: true });
    expect(mock.toast.success).toHaveBeenCalledWith("PTS preparation reviewed. Any existing Paid status is preserved; this does not confirm payout.");
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations));
    expect(mock.mutations.some(node => node.path === "remittance.pushToAgents")).toBe(false);
  });

  it("fresh agent Paid claims do not fabricate receipt and offer optional original receipt payload with refreshed caches", async () => {
    mock.data["commissionClaims.myCommissions"] = [booking({ claim: { id: 99, status: "paid", claimedAt: "2026-12-01", paidAt: "2026-12-15", agentPaymentReceivedAt: null } })];
    await render(<AgentCommissions />);
    await selectTab("Paid");
    expect(container.textContent).toContain("do not require your acknowledgement");
    expect(container.textContent).not.toContain("paid into your account");
    expect(container.textContent).not.toContain("Payment received — you confirmed");
    expect(container.querySelector('[data-commission-booking-row]')?.textContent).toContain("Paid");
    expect(mock.mutations).toEqual([]);
    await click(button("Confirm payment received"));
    expect(mock.mutations).toEqual([{ path: "commissionClaims.markAgentPaid", input: { claimIds: [99] } }]);
    await succeed("commissionClaims.markAgentPaid", { updatedCount: 1 });
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations.filter(path => !path.startsWith("remittance."))));
    expect(container.querySelector('[data-commission-booking-row]')?.textContent).toContain("Paid");
    expect(container.textContent).not.toContain("No paid commissions yet");
  });

  it("fresh receipt-confirmed Paid claims show the actual receipt date and no duplicate receipt button", async () => {
    mock.data["commissionClaims.myCommissions"] = [booking({ claim: { id: 99, status: "paid", claimedAt: "2026-12-01", paidAt: "2026-12-15", agentPaymentReceivedAt: "2026-12-16" } })];
    await render(<AgentCommissions />);
    await selectTab("Paid");
    expect(container.textContent).toContain("Payment received — you confirmed: 16/12/2026");
    expect(button("Confirm payment received")).toBeUndefined();
    expect(mock.mutations).toEqual([]);
  });

  it("fresh admin staff-paid claims say Paid, never Confirmed by Agent or Payment received without receipt evidence", async () => {
    mock.data["commissionClaims.all"] = [{ id: 99, bookingId: 41, agentId: 2, agentName: "Fictional Agent", agentEmail: "agent@example.test", status: "paid", claimedAt: "2026-12-01", paidAt: "2026-12-15", agentPaymentReceivedAt: null, booking: { clientName: "Paid family", expectedCommission: 125.5 } }];
    await render(<AdminCommissions />);
    await selectTab("Paid");
    expect(container.querySelector('[data-claim-id="99"]')?.textContent).toContain("Paid");
    expect(container.textContent).not.toContain("Confirmed by Agent");
    expect(container.textContent).not.toContain("Payment received");
    expect(mock.mutations).toEqual([]);
  });

  it("payment summary and agent CSV only export information and never confirm payment or open the confirmation dialog", async () => {
    remittanceFixtures();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fictional-payment-summary");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await render(<RemittanceManagement />);
    await chooseBatch();
    await selectTab("Agent View");
    await click(button("Payment Summary"));
    await click(button("Export CSV"));
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenCalledTimes(2);
    expect(mock.mutations).toEqual([]);
    expect(mock.invalidations).toEqual([]);
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

});
