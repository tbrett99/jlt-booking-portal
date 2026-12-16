// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMonths } from "date-fns";

// Keep React, Wouter and every UI component real; only replace external tRPC transport.
const transport = vi.hoisted(() => ({
  empty: [] as unknown[],
  data: {} as Record<string, unknown>,
  calls: [] as { path: string; input: unknown }[],
  mutations: [] as { path: string; input: unknown }[],
  pending: new Set<string>(),
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): any => new Proxy({}, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate" || key === "refetch") return vi.fn(async () => undefined);
      if (key === "useQuery") return (input: unknown) => {
        transport.calls.push({ path, input });
        return { data: Object.hasOwn(transport.data, path) ? transport.data[path] : transport.empty, isLoading: false, isFetching: false, isError: false };
      };
      if (key === "useMutation") return () => ({
        isPending: transport.pending.has(path),
        mutate: (input: unknown) => transport.mutations.push({ path, input }),
      });
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});

import AgentCommissions from "./AgentCommissions";

let container: HTMLDivElement;
let root: Root;
const booking = (overrides: Record<string, unknown> = {}) => ({
  id: 41, clientName: "Ready family", departureDate: new Date("2026-12-20T12:00:00Z"),
  finalSupplierPaymentDate: new Date("2026-12-17T12:00:00Z"), ptsRef: "PTS-0041",
  currentStage: "Commission Claimable", expectedCommission: 125.5, claim: null, ...overrides,
});
const claim = (status: string, overrides: Record<string, unknown> = {}) => ({
  id: 99, status, claimedAt: new Date("2026-12-01T12:00:00Z"), paidAt: null, ...overrides,
});
const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
const button = (label: string) => buttons().find(item => item.textContent?.trim() === label)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function render() { await act(async () => root.render(<AgentCommissions />)); }
async function selectTab(label: string) {
  const target = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find(item => item.textContent?.trim().startsWith(label))!;
  expect(target).toBeTruthy();
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    target.click();
  });
}
const queue = () => container.querySelector<HTMLElement>('[aria-labelledby="commission-claims-heading"]')!;
const rows = () => Array.from(queue().querySelectorAll<HTMLElement>("[data-commission-booking-row]"));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("External network forbidden in commissions reference tests"); }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  window.history.replaceState(null, "", "/commissions");
  transport.data = {};
  transport.calls = [];
  transport.mutations = [];
  transport.pending.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(fetch).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("AgentCommissions approved reference composition", () => {
  it("mounts a compact heading, four actual summaries, a single amber notice, slim process strip, full-width queue and two bottom panels", async () => {
    transport.data["commissionClaims.myCommissions"] = [
      booking(),
      booking({ id: 42, clientName: "Pending family", currentStage: "Added to PTS", expectedCommission: 40 }),
      booking({ id: 43, expectedCommission: 75, claim: claim("awaiting_payment") }),
      booking({ id: 44, expectedCommission: 100, claim: claim("paid") }),
      booking({ id: 45, expectedCommission: 20, claim: claim("processing") }),
      booking({ id: 46, expectedCommission: 999, claim: claim("top_up_required", { topUpAmountPence: 2500 }) }),
    ];
    await render();
    const page = container.querySelector<HTMLElement>(".portal-page")!;
    expect(page.className).toContain("gap-4");
    expect(page.className).not.toContain("portal-v2-page");
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    const heading = container.querySelector("header")!;
    expect(heading.className).not.toContain("portal-v2-hero");
    expect(heading.querySelector('a[href="/commission-timeline"]')?.textContent?.trim()).toBe("View timeline");
    const summary = container.querySelector<HTMLElement>(".portal-commission-summary")!;
    expect(summary.className).toContain("grid-cols-2 lg:grid-cols-4");
    expect(summary.querySelectorAll('[data-slot="card"]')).toHaveLength(4);
    expect(Array.from(summary.querySelectorAll('[data-slot="card"]')).map(card => card.textContent)).toEqual([
      "Pending£40.001 booking", "Ready to Claim£125.501 booking", "Awaiting Payment£75.001 booking", "Total Paid£100.001 booking",
    ]);
    expect(Array.from(summary.querySelectorAll<HTMLElement>('[data-slot="card-content"]')).every(content => content.className.includes("py-3"))).toBe(true);
    const notices = container.querySelectorAll<HTMLElement>('[aria-label="Top-up confirmation"]');
    expect(notices).toHaveLength(1);
    expect(notices[0].style.background).toBe("#fffbeb");
    const strip = container.querySelector<HTMLElement>("[data-commission-process-strip]")!;
    expect(strip.className).toContain("py-2");
    expect(strip.textContent).toContain("JLT approval is required");
    expect(summary.compareDocumentPosition(notices[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(notices[0].compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.compareDocumentPosition(queue()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(queue().className).toContain("portal-panel");
    expect(queue().parentElement?.className).toContain("flex-col");
    const context = container.querySelector<HTMLElement>('aside[aria-label="Commission context"]')!;
    expect(queue().compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(context.className).toContain("lg:grid-cols-2");
    expect(context.children).toHaveLength(2);
    expect(context.textContent).toContain("Total commissions across all bookings: £360.50");
    expect(context.textContent).toContain("seven full days have passed after the client’s departure date");
    const disclosure = context.querySelector("details")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.textContent).not.toContain("seven full days");
    expect(context.textContent).toContain("Claims wait until seven full days after departure");
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(7);
    expect(transport.calls).toEqual([
      { path: "commissionClaims.myCommissions", input: undefined },
      { path: "remittance.getMyRemittances", input: undefined },
      { path: "commissionClaims.myTimeline", input: undefined },
    ]);
  });

  it("uses one mounted dense row per booking, explicit phone stacking, readable reference/date/amount cells and the original claim actions", async () => {
    transport.data["commissionClaims.myCommissions"] = [booking(), booking({ id: 42, clientName: "Second family", ptsRef: null, finalSupplierPaymentDate: null, expectedCommission: 0 })];
    await render();
    expect(rows()).toHaveLength(2);
    for (const row of rows()) {
      expect(row.className).toContain("grid-cols-1");
      expect(row.className).toContain("lg:grid-cols-[");
      expect(row.className).toContain("py-2.5");
      expect(row.className).not.toContain("p-4");
      expect(row.className).not.toContain("portal-panel");
      expect(row.children).toHaveLength(5);
      expect(row.querySelector("details")).toBeNull();
    }
    expect(rows()[0].textContent).toContain("Booking #41 · PTS-0041");
    expect(rows()[0].textContent).toContain("20/12/2026");
    expect(rows()[0].textContent).toContain("Supplier final payment17/12/2026");
    expect(rows()[0].textContent).toContain("guide only");
    expect(rows()[0].textContent).toContain("£125.50");
    expect(rows()[0].querySelector('a[href="/bookings/41"]')).toBeTruthy();
    expect(rows()[1].textContent).toContain("No PTS reference");
    expect(rows()[1].textContent).toContain("Supplier final payment—");
    expect(rows()[1].textContent).toContain("£0.00");
    expect(buttons().filter(item => item.textContent === "Claim Commission")).toHaveLength(2);
    expect(transport.mutations).toEqual([]);
  });

  it("retains the full manual-claim warning and both declarations before accepting a genuine zero commission", async () => {
    transport.data["commissionClaims.myCommissions"] = [booking({ expectedCommission: 0 })];
    await render();
    await click(button("Claim Commission"));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.body.textContent).toContain("amendments cannot be made to that file");
    expect(document.body.textContent).toContain("new PTS file will need to be created");
    expect(document.body.textContent).toContain("no further amendments, reimbursements, or refunds are due");
    const next = button("Continue to claim details");
    expect(next.disabled).toBe(true);
    await click(document.getElementById("booking-complete-confirmation")!);
    expect(next.disabled).toBe(true);
    await click(document.getElementById("key-supplier-no")!);
    expect(next.disabled).toBe(false);
    await click(next);
    expect((document.getElementById("gross-amount") as HTMLInputElement).value).toBe("0.00");
    await click(button("Submit Claim"));
    expect(transport.mutations).toEqual([{ path: "commissionClaims.claim", input: {
      bookingId: 41, bookingType: "other", grossAmount: 0, bookingCompleteConfirmed: true, hasKeyTransferSupplier: false,
    } }]);
  });

  it("preserves the too-early claim lock and awaiting-payment warning and receipt payload in compact rows", async () => {
    transport.data["commissionClaims.myCommissions"] = [
      booking({ departureDate: addMonths(new Date(), 6) }),
      booking({ id: 43, clientName: "Payment family", claim: claim("awaiting_payment") }),
    ];
    await render();
    expect(button("Claim Commission")).toBeUndefined();
    expect(queue().textContent).toContain("Not yet claimable");
    expect(queue().textContent).toContain("26w until departure");
    await selectTab("Awaiting Payment");
    expect(queue().textContent).toContain("Once the money reaches your account");
    expect(queue().textContent).toContain("claims processed after Wednesday");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].parentElement?.parentElement?.className).toContain("lg:grid-cols-[minmax(0,1fr)_11rem]");
    await click(button("Confirm payment received"));
    expect(transport.mutations).toEqual([{ path: "commissionClaims.markAgentPaid", input: { claimIds: [99] } }]);
  });

  it("keeps compact top-up files identifiable, retains notes/amounts, requires confirmation and blocks duplicate submissions", async () => {
    transport.data["commissionClaims.myCommissions"] = [booking({ clientName: "Top-up family", claim: claim("top_up_required", { topUpAmountPence: 2500, topUpNote: "Supplier adjustment — review the correct file." }) })];
    await render();
    await click(button("View top-ups & notify JLT"));
    const row = container.querySelector<HTMLElement>("[data-commission-top-up-row]")!;
    expect(row.id).toBe("agent-top-up-booking-41");
    expect(row.className).toContain("grid-cols-1");
    expect(row.className).toContain("lg:grid-cols-[");
    expect(row.className).toContain("py-2.5");
    expect(row.textContent).toContain("Booking #41");
    expect(row.textContent).toContain("Amount to top up: £25.00");
    expect(row.textContent).toContain("Supplier adjustment — review the correct file.");
    const notify = row.querySelector<HTMLButtonElement>("button")!;
    expect(notify.getAttribute("aria-label")).toBe("I've topped up — notify JLT for Top-up family, booking 41");
    await click(notify);
    expect(transport.mutations).toEqual([]);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("it does not charge you or verify that the money has arrived");
    expect(dialog.textContent).toContain("Requested top-up: £25.00");
    expect(dialog.className).toContain("overflow-y-auto");
    await click(button("Confirm top-up & notify JLT"));
    await click(button("Confirm top-up & notify JLT"));
    expect(transport.mutations).toEqual([{ path: "commissionClaims.agentNotifyTopUpComplete", input: { claimId: 99 } }]);
  });

  it("honours the real Wouter top-up deep link and disables transport-pending notification controls", async () => {
    window.history.replaceState(null, "", "/commissions?tab=top-up&booking=41");
    transport.pending.add("commissionClaims.agentNotifyTopUpComplete");
    transport.data["commissionClaims.myCommissions"] = [booking({ claim: claim("top_up_required") })];
    await render();
    expect(container.querySelector('[role="tab"][data-state="active"]')?.textContent).toContain("Top-ups required");
    expect(container.querySelector("#agent-top-up-booking-41")?.className).toContain("ring-1");
    expect(button("I've topped up — notify JLT").disabled).toBe(true);
    expect(transport.mutations).toEqual([]);
  });

  it("keeps pending missing-amount guidance visible outside optional disclosure and retains each booking action", async () => {
    transport.data["commissionClaims.myCommissions"] = [booking({ clientName: "Amount unknown", currentStage: "Added to PTS", expectedCommission: null })];
    await render();
    const context = container.querySelector<HTMLElement>('aside[aria-label="Commission context"]')!;
    expect(context.textContent).toContain("1 booking is missing a commission amount");
    expect(context.textContent).toContain("Amount unknown");
    const warning = Array.from(context.querySelectorAll("p")).find(p => p.textContent?.includes("missing a commission amount"))!;
    expect(warning.closest("details")).toBeNull();
    await click(Array.from(context.querySelectorAll<HTMLButtonElement>("button")).find(item => item.textContent === "Pending")!);
    expect(queue().textContent).toContain("These bookings have commission due but aren't ready to claim yet");
    expect(rows()[0].textContent).toContain("No amount set");
    expect(rows()[0].querySelector('a[href="/bookings/41"]')?.textContent).toBe("Add your expected commission →");
    expect(transport.mutations).toEqual([]);
  });

  it("retains remittance batch grouping, all financial columns and current net/80% display semantics", async () => {
    transport.data["remittance.getMyRemittances"] = [{
      id: 7, batchName: "Week 50", weekOf: new Date("2026-12-07T12:00:00Z"), clientName: "Remittance family", ptsRef: "PTS-7", returnDate: "20/12/2026", pax: 2,
      currency: "GBP", totalIn: 500, totalOut: 200, sfi: 5, safi: 3, ptrc: 2, pts: 10, vatFromPortal: 20, vatFromPts: 40, remittance: 120, remit80: 80,
    }];
    await render();
    await selectTab("Remittances");
    const table = queue().querySelector("table")!;
    expect(table.caption?.textContent).toBe("Week 50 — remittance breakdown");
    expect(table.querySelectorAll("thead th")).toHaveLength(14);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(table.querySelectorAll("tbody td")).toHaveLength(14);
    expect(table.querySelectorAll("tbody td")[11].textContent).toContain("−£20.00");
    expect(table.querySelectorAll("tbody td")[12].textContent).toContain("£100.00");
    expect(table.querySelectorAll("tbody td")[13].textContent).toContain("£80.00");
    expect(table.closest(".portal-table-scroll")).toBeTruthy();
    expect(table.querySelector("tbody")?.className).toContain("md:table-row-group");
    expect(button("Export CSV")).toBeTruthy();
    expect(queue().textContent).toContain("Your 80% share is shown below");
    expect(transport.mutations).toEqual([]);
  });
});
