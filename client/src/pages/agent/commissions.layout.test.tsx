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
}));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useSearch: () => "",
  useLocation: () => ["/commissions", vi.fn()],
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate" || key === "refetch") return vi.fn(async () => undefined);
      if (key === "useQuery") return (input: unknown) => {
        mock.calls.push({ path, input });
        return { data: Object.hasOwn(mock.data, path) ? mock.data[path] : mock.empty, isLoading: false, isFetching: false, isError: false, refetch: vi.fn() };
      };
      if (key === "useMutation") return () => ({
        isPending: false,
        mutate: (input: unknown) => mock.mutations.push({ path, input }),
      });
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
    expect(rail.textContent).toContain("agent payment receipt remain separate");
  });

  it("keeps remittance working views separate from the single batch selection/payment-run context", async () => {
    await render(<RemittanceManagement />);
    expect(container.querySelector('[aria-label="Remittance working views"] [role="tablist"]')).toBeTruthy();
    expect(container.querySelectorAll('section[aria-label="Remittance batch context"]')).toHaveLength(1);
    expect(container.querySelector('section[aria-label="Remittance batch context"]')?.textContent).toContain("Awaiting Payment until the agent confirms receipt");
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
});
