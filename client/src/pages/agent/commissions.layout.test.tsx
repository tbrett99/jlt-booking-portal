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
  requests: [] as { path: string; input: unknown; handlers: any; completed: boolean }[],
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
        const [isPending, setPending] = React.useState(false);
        const callbacks = { ...handlers, onSettled: () => { handlers?.onSettled?.(); setPending(false); } };
        mock.handlers[path] = callbacks;
        return { isPending, mutate: (input: unknown) => {
          mock.mutations.push({ path, input });
          mock.requests.push({ path, input, handlers: callbacks, completed: false });
          setPending(true);
        } };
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
  mock.data = { "auth.me": { id: 2, role: "admin" } };
  mock.calls = [];
  mock.mutations = [];
  mock.invalidations = [];
  mock.handlers = {};
  mock.requests = [];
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
function remittanceFixtures(totalLines = 2, unmatchedLines = 1) {
  mock.data["remittance.getBatches"] = [
    { id: 7, name: "Fictional paid batch", weekOf: "2026-12-14", totalRemittance: "500.00", totalLines, matchedLines: totalLines - unmatchedLines, unmatchedLines, pushedToAgentsAt: null },
    { id: 8, name: "Other fictional batch", weekOf: "2026-12-21", totalRemittance: "200.00", totalLines: 1, matchedLines: 1, unmatchedLines: 0, pushedToAgentsAt: null },
  ];
  mock.data["remittance.getAgentView"] = [{ agentName: "Fictional Agent", agentEmail: "agent@example.test", totalRemit80: "400.00", lines: [{ id: 31, clientName: "Fictional family", ptsRef: "PTS-31", remit80: "400.00", pushedToAgent: false }] }];
}
async function chooseBatch(label = "Fictional paid batch") {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Select remittance batch"]')!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent?.includes(label))!;
  expect(option).toBeTruthy();
  await click(option);
}
async function succeed(path: string, data: unknown, input: unknown = {}) {
  const request = mock.requests.findLast(item => item.path === path && !item.completed);
  await act(async () => {
    await (request?.handlers ?? mock.handlers[path]).onSuccess?.(data, request?.input ?? input);
    (request?.handlers ?? mock.handlers[path]).onSettled?.();
    if (request) request.completed = true;
  });
}
async function submitPayment() {
  await click(button("Confirm payment & push to agents"));
  const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(node => node.textContent?.trim() === "Confirm payment & push to agents")!;
  await click(confirm);
  return confirm;
}
const paymentResult = () => container.querySelector<HTMLElement>('[aria-label="Latest payment confirmation result"]');
const resultCount = (label: string) => Array.from(paymentResult()!.querySelectorAll("dt")).find(node => node.textContent === label)?.nextElementSibling?.textContent;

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
    expect(container.querySelector('section[aria-label="Remittance batch context"]')?.textContent).toContain("become Commission Paid regardless of pipeline stage");
    expect(container.querySelector('section[aria-label="Remittance batch context"]')?.textContent).toContain("a missing claim is created from the remittance");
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
    expect(mock.handlers["remittance.pushToAgents"].retry).toBe(false);
    expect(dialog.textContent).toContain("payment to the agents has already been made");
    expect(dialog.textContent).toContain("verified matched bookings Commission Paid regardless of their current pipeline stage");
    expect(dialog.textContent).toContain("remittance creates an audited Paid record");
    expect(dialog.textContent).toContain("no prior agent claim or receipt acknowledgement is required");
    expect(dialog.textContent).toContain("No bank transfer is executed");
    expect(dialog.textContent).toContain("missing or wrong financial payees");
    expect(dialog.textContent).not.toContain("held claims remain unpaid");
    expect(mock.mutations).toEqual([]);
    await click(button("Cancel"));
    await selectTab("Agent View");
    await click(button("Push to Agents (1)"));
    expect(mock.mutations).toEqual([]);
    const confirm = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(node => node.textContent?.trim() === "Confirm payment & push to agents")!;
    await act(async () => { confirm.click(); confirm.click(); });
    expect(confirm.disabled).toBe(true);
    expect(confirm.textContent).toContain("Confirming…");
    expect(button("Cancel").disabled).toBe(true);
    expect(mock.mutations).toEqual([{ path: "remittance.pushToAgents", input: { batchId: 7 } }]);
  });

  it("reports actual paid/already-paid/skipped counts and reasons, refreshes all related caches, and never reports success for an error", async () => {
    // Supersedes the old raw-reason giant toast and inconsistent pushed=3 / Paid=2 fixture.
    remittanceFixtures(3, 0);
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 2, paidCount: 1, alreadyPaidCount: 1, skippedCount: 1, skipped: [{ lineId: 33, bookingId: 43, reason: "payee_mismatch" }] });
    expect(mock.toast.warning).toHaveBeenCalledWith("2 published · 1 need attention");
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(paymentResult()?.textContent).toContain("Financial payee does not match: 1");
    expect(paymentResult()?.textContent).not.toContain("payee_mismatch");
    expect(resultCount("Newly published")).toBe("2");
    expect(resultCount("Newly Paid (including remittance-created records)")).toBe("1");
    expect(resultCount("Existing Paid published for the first time")).toBe("1");
    expect(mock.invalidations).toEqual(expect.arrayContaining(payoutInvalidations));
    mock.invalidations = [];
    remittanceFixtures(2, 0);
    await render(<RemittanceManagement key="fresh-success-batch" />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 2, paidCount: 2, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(mock.toast.success).toHaveBeenCalledWith("2 published · 0 need attention");
    expect(paymentResult()?.textContent).not.toContain("Financial payee does not match");
    await submitPayment();
    vi.clearAllMocks(); mock.invalidations = [];
    await act(async () => {
      mock.handlers["remittance.pushToAgents"].onError({ message: "Rejected" });
      mock.handlers["remittance.pushToAgents"].onSettled();
      mock.requests.findLast(item => item.path === "remittance.pushToAgents")!.completed = true;
    });
    expect(mock.toast.error).toHaveBeenCalledWith("Payment confirmation failed: Rejected");
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(mock.invalidations).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(mock.mutations).toHaveLength(3);
    expect(resultCount("Newly published")).toBe("2");
    await click(button("Cancel"));
    remittanceFixtures(0, 0);
    await render(<RemittanceManagement key="empty-batch" />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(mock.toast.message).toHaveBeenCalledWith("No new publications · no lines need attention");
    expect(mock.toast.success).not.toHaveBeenCalled();
  });

  it("keeps thousands of already-published replay lines informational with a short toast and no rendered issue list", async () => {
    const skipped = Array.from({ length: 3500 }, (_, index) => ({ lineId: index + 1, bookingId: index + 10001, reason: "already_pushed" }));
    remittanceFixtures(skipped.length, 0);
    const store = vi.spyOn(Storage.prototype, "setItem");
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    const readsBeforeResult = mock.calls.length;
    await succeed("remittance.pushToAgents", { pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: skipped.length, skipped });
    expect(mock.toast.message).toHaveBeenCalledWith("No new publications · 3500 already published, unchanged");
    expect(mock.toast.message.mock.calls[0]).toHaveLength(1);
    expect(mock.toast.message.mock.calls[0][0].length).toBeLessThan(90);
    expect(mock.toast.warning).not.toHaveBeenCalled();
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(resultCount("Newly published")).toBe("0");
    expect(resultCount("Newly Paid (including remittance-created records)")).toBe("0");
    expect(resultCount("Existing Paid published for the first time")).toBe("0");
    expect(resultCount("Already published — unchanged")).toBe("3500");
    expect(resultCount("Need attention")).toBe("0");
    expect(paymentResult()!.querySelector("details")).toBeNull();
    expect(paymentResult()!.textContent?.length).toBeLessThan(800);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mock.calls.slice(readsBeforeResult).every(call => ["auth.me", "remittance.getBatches", "remittance.getJaninesView", "remittance.getNeedsReview"].includes(call.path))).toBe(true);
    expect(store).not.toHaveBeenCalled();
    expect(mock.mutations).toEqual([{ path: "remittance.pushToAgents", input: { batchId: 7 } }]);
  });

  it("persists mixed publication and human-grouped exceptions after the dialog closes with optional scrollable paged IDs", async () => {
    const replay = Array.from({ length: 3000 }, (_, index) => ({ lineId: index + 10000, bookingId: index + 20000, reason: "already_pushed" }));
    const reasons = ["unmatched", "missing_booking", "missing_claim", "missing_payee", "payee_mismatch", "duplicate_remittance", "unsupported_currency", "invalid_linkage", "ineligible_claim", "contract_departure_hold", "membership_arrears", "Membership arrears hold", "future_server_code"];
    const exceptions = Array.from({ length: 780 }, (_, index) => ({ lineId: index + 1, bookingId: index % reasons.length === 0 ? null : index + 101, reason: reasons[index % reasons.length] }));
    remittanceFixtures(3783, 60);
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 3, paidCount: 2, alreadyPaidCount: 1, skippedCount: 3780, skipped: [...replay, ...exceptions] });
    expect(mock.toast.warning).toHaveBeenCalledWith("3 published · 780 need attention");
    expect(mock.toast.warning.mock.calls[0]).toHaveLength(1);
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(resultCount("Newly published")).toBe("3");
    expect(resultCount("Newly Paid (including remittance-created records)")).toBe("2");
    expect(resultCount("Existing Paid published for the first time")).toBe("1");
    expect(resultCount("Already published — unchanged")).toBe("3000");
    expect(resultCount("Need attention")).toBe("780");
    const groups = paymentResult()!.querySelector('[aria-label="Issues grouped by reason"]')!;
    expect(groups.textContent).toContain("Financial payee does not match: 60");
    expect(groups.textContent).toContain("Membership payment review required: 120");
    expect(groups.textContent).toContain("Other issue requiring review: 60");
    expect(groups.textContent).toContain("Booking not found: 60");
    expect(groups.textContent).toContain("Unsupported currency: 60");
    expect(groups.textContent).not.toContain("future_server_code");
    expect(groups.textContent).not.toContain("already_pushed");
    expect(paymentResult()!.querySelector('[aria-label="Payment confirmation exception details"]')).toBeNull();
    const details = paymentResult()!.querySelector("details")!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    const list = paymentResult()!.querySelector('[aria-label="Payment confirmation exception details"]')!;
    expect(list.classList.contains("max-h-64")).toBe(true);
    expect(list.classList.contains("overflow-y-auto")).toBe(true);
    expect(list.querySelectorAll("li")).toHaveLength(25);
    expect(list.textContent).toContain("Line 1 · Booking not linked — Unmatched remittance line");
    expect(list.textContent).toContain("Line 2 · Booking 102 — Booking not found");
    expect(list.textContent).not.toContain("Line 10000");
    await click(button("Next issues"));
    expect(list.textContent).toContain("Line 26");
    expect(list.querySelectorAll("li")).toHaveLength(25);
    await selectTab("Agent View");
    expect(paymentResult()).toBeTruthy();
    expect(paymentResult()!.textContent).toContain("3 published · 780 need attention");
    expect(mock.mutations).toHaveLength(1);
  });

  it("reports first publication of an existing Paid record as success while replay remains unchanged", async () => {
    remittanceFixtures(2, 0);
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 1, paidCount: 0, alreadyPaidCount: 1, skippedCount: 1, skipped: [{ lineId: 32, bookingId: 42, reason: "already_pushed" }] });
    expect(mock.toast.success).toHaveBeenCalledWith("1 published · 0 need attention");
    expect(mock.toast.warning).not.toHaveBeenCalled();
    expect(resultCount("Newly Paid (including remittance-created records)")).toBe("0");
    expect(resultCount("Existing Paid published for the first time")).toBe("1");
    expect(resultCount("Already published — unchanged")).toBe("1");
  });

  it("clears the result on batch changes and ignores a late response even after switching back without automatic retries", async () => {
    remittanceFixtures(1, 0);
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 1, paidCount: 1, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(paymentResult()).toBeTruthy();
    await chooseBatch("Other fictional batch");
    expect(paymentResult()).toBeNull();
    await chooseBatch();
    expect(paymentResult()).toBeNull();
    await submitPayment();
    const late = mock.requests.findLast(item => item.path === "remittance.pushToAgents")!;
    await chooseBatch("Other fictional batch");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await chooseBatch();
    await click(button("Confirm payment & push to agents"));
    vi.clearAllMocks(); mock.invalidations = [];
    await act(async () => { late.handlers.onSuccess({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 1, skipped: [{ lineId: 31, bookingId: 41, reason: "already_pushed" }] }, late.input); late.handlers.onSettled(); late.completed = true; });
    expect(paymentResult()).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(mock.toast.warning).not.toHaveBeenCalled();
    expect(mock.toast.message).not.toHaveBeenCalled();
    expect(mock.invalidations).toEqual([]);
    expect(mock.mutations).toEqual([
      { path: "remittance.pushToAgents", input: { batchId: 7 } },
      { path: "remittance.pushToAgents", input: { batchId: 7 } },
    ]);
  });

  it("clears results on actor changes and rejects late success and errors from the previous account", async () => {
    remittanceFixtures(1, 0);
    await render(<RemittanceManagement />);
    await chooseBatch();
    await submitPayment();
    await succeed("remittance.pushToAgents", { pushed: 1, paidCount: 1, alreadyPaidCount: 0, skippedCount: 0, skipped: [] });
    expect(paymentResult()).toBeTruthy();
    await submitPayment();
    const late = mock.requests.findLast(item => item.path === "remittance.pushToAgents")!;
    mock.data["auth.me"] = { id: 3, role: "admin" };
    await render(<RemittanceManagement />);
    expect(paymentResult()).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    mock.data["auth.me"] = { id: 2, role: "admin" };
    await render(<RemittanceManagement />);
    vi.clearAllMocks(); mock.invalidations = [];
    await act(async () => {
      late.handlers.onSuccess({ pushed: 0, paidCount: 0, alreadyPaidCount: 0, skippedCount: 1, skipped: [{ lineId: 31, bookingId: 41, reason: "already_pushed" }] }, late.input);
      late.handlers.onError({ message: "Previous account failure" });
      late.handlers.onSettled(); late.completed = true;
    });
    expect(paymentResult()).toBeNull();
    expect(mock.toast.success).not.toHaveBeenCalled();
    expect(mock.toast.warning).not.toHaveBeenCalled();
    expect(mock.toast.message).not.toHaveBeenCalled();
    expect(mock.toast.error).not.toHaveBeenCalled();
    expect(mock.invalidations).toEqual([]);
    expect(mock.mutations).toHaveLength(2);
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
