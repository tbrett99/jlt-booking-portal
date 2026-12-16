// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  reads: vi.fn(),
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  network: vi.fn(() => { throw new Error("Network is forbidden in booking reference-layout tests"); }),
}));

// No page, business component, router, auth hook or UI primitive is mocked.
vi.mock("@/lib/trpc", () => {
  const cache = new Map<string, any>();
  function branch(parts: string[] = []): any {
    const path = parts.join(".");
    if (cache.has(path)) return cache.get(path);
    const node = new Proxy({}, { get(_target, property: string) {
      if (property === "useUtils") return () => branch();
      if (property === "useQuery") return (input?: any, options?: any) => {
        transport.reads(path, input, options);
        return { data: transport.data[path], isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn(async () => undefined) };
      };
      if (property === "useMutation") return () => {
        transport.calls[path] ??= vi.fn(async () => ({}));
        return { mutate: transport.calls[path], mutateAsync: transport.calls[path], isPending: false, error: null };
      };
      if (["invalidate", "cancel", "setData"].includes(property)) return vi.fn(async () => undefined);
      if (property === "getData") return () => transport.data[path];
      return branch([...parts, property]);
    } });
    cache.set(path, node);
    return node;
  }
  return { trpc: branch() };
});

import AdminBookingDetail from "./AdminBookingDetail";

let root: Root;
let container: HTMLDivElement;
const booking = () => ({
  id: 71, agentId: 3, agentName: "Example Agent", clientName: "Test Traveller", clientEmail: "traveller@example.test",
  currentStage: "Added to PTS", destination: "Spain", passengers: 2, numberOfNights: 7,
  departureDate: "2027-06-20", bookedDate: "2026-12-01", finalSupplierPaymentDate: "2027-05-01",
  ptsRef: "PTS-71", topdogRef: "TD-71", crmRef: "ORB-71", grossCost: "2400.00", expectedCommission: "120.00",
  reimbursementsRequired: false, orbitMarginPct: null, reducedMarginApproved: false, fnfVoucherUsed: false,
});

beforeEach(() => {
  vi.clearAllMocks();
  transport.calls = {};
  transport.data = {
    "auth.me": { id: 17, name: "Example Admin", role: "admin", email: "admin@example.test" },
    "bookings.byId": booking(),
    "notes.getUnreadCountForBooking": { count: 0 },
  };
  window.history.replaceState(null, "", "/admin/bookings/71");
  window.localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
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
async function mount() {
  await act(async () => root.render(<Route path="/admin/bookings/:id"><AdminBookingDetail /></Route>));
}
function button(text: string, scope: ParentNode = container) {
  const target = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === text);
  expect(target, `button: ${text}`).toBeTruthy();
  return target!;
}
async function click(text: string, scope: ParentNode = container) { await act(async () => button(text, scope).click()); }
function precedes(first: Element, second: Element) {
  expect(first, "first mounted layout node").toBeTruthy();
  expect(second, "second mounted layout node").toBeTruthy();
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}
function noActions() { expect(Object.values(transport.calls).every(call => call.mock.calls.length === 0)).toBe(true); }
async function selectTab(text: string) {
  const target = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(node => node.textContent?.trim() === text)!;
  expect(target).toBeTruthy();
  await act(async () => {
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    target.click();
  });
  expect(target.getAttribute("aria-selected")).toBe("true");
}

describe("Admin booking reference layout — real mounted DOM", () => {
  it("leads with compact identity, a single reassign/task action and exactly four factual summary cards", async () => {
    await mount();
    const header = container.querySelector(".portal-page-header")!;
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    for (const fact of ["Test Traveller", "Booking #71", "ORB-71", "Spain", "2 passengers (excl. infants)", "7 nights", "Added to PTS", "Example Agent"]) expect(header.textContent).toContain(fact);
    expect(Array.from(header.querySelectorAll("button")).filter(node => node.textContent?.trim() === "Create Task")).toHaveLength(1);
    expect(Array.from(header.querySelectorAll("button")).filter(node => node.textContent?.trim() === "Change agent")).toHaveLength(1);
    const cards = container.querySelectorAll('[aria-label="Booking key dates and values"] > article');
    expect(cards).toHaveLength(4);
    expect(Array.from(cards).map(node => node.querySelector("h2")!.textContent)).toEqual(["Final supplier payment", "Departure", "Booking value", "Expected commission (estimated)"]);
    expect(Array.from(cards).map(node => node.querySelector("p")!.textContent)).toEqual(["01 May 2027", "20 Jun 2027", "£2400.00", "£120.00"]);
    precedes(header, cards[0]);
    precedes(cards[3], container.querySelector('main[aria-label="Booking operational workspace"]')!);
    noActions();
  });

  it.each([
    ["missing", null, null, "—", "—"],
    ["numeric zero", 0, 0, "—", "—"],
    ["string zero", "0.00", "0.00", "£0.00", "£0.00"],
  ])("preserves existing truthy financial display semantics for %s without inventing payable status", async (_label, grossCost, expectedCommission, grossText, commissionText) => {
    transport.data["bookings.byId"] = { ...booking(), grossCost, expectedCommission, finalSupplierPaymentDate: null };
    await mount();
    const values = Array.from(container.querySelectorAll('[aria-label="Booking key dates and values"] > article > p')).map(node => node.textContent);
    expect(values).toEqual(["—", "20 Jun 2027", grossText, commissionText]);
    expect(container.querySelector('[aria-label="Booking key dates and values"]')!.textContent).not.toContain("Claimable");
    noActions();
  });

  it("puts read-only details and the original notes tabs before documents/requests and puts main before phone context", async () => {
    await mount();
    const main = container.querySelector('main[aria-label="Booking operational workspace"]')!;
    const rail = container.querySelector('aside[aria-label="Booking controls and financial context"]')!;
    precedes(main, rail);
    expect(main.className).not.toMatch(/order-last|order-first/);
    expect(rail.className).not.toMatch(/order-last|order-first/);
    const details = main.querySelector("#booking-details")!;
    const notes = main.querySelector("#booking-notes")!;
    const docs = main.querySelector("#booking-documents")!;
    const requests = main.querySelector("#booking-requests")!;
    expect(details.querySelectorAll("input,textarea,[role=combobox]")).toHaveLength(0);
    expect(details.textContent).toContain("Passengers (excl. infants)");
    expect(notes.textContent).toContain("Notes & messages");
    expect(notes.querySelectorAll('[role="tab"]')).toHaveLength(2);
    precedes(details, notes); precedes(notes, docs); precedes(docs, requests);
    const status = rail.querySelector('[aria-label="Stage and administrative actions"]')!;
    const attention = container.querySelector('[aria-label="Booking activity summary"]')!;
    const overview = rail.querySelector('[aria-label="Booking quick overview"]')!;
    const history = rail.querySelector("#booking-history")!;
    const editor = rail.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    precedes(container.querySelector(".portal-page-header")!, attention);
    precedes(attention, container.querySelector('[aria-label="Booking key dates and values"]')!);
    precedes(attention, main); precedes(overview, status); precedes(status, history); precedes(history, editor);
    expect(status.textContent).toContain("Commission review & booking status");
    expect(history.textContent).toContain("Recent activity");
    expect(editor.open).toBe(false);
    noActions();
  });

  it("keeps all five native section anchors and the existing attention jump contract reachable without transport writes", async () => {
    transport.data["cancellations.byBooking"] = [{ id: 8, status: "pending", confirmedAt: "2026-12-02" }];
    await mount();
    const anchors = container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Booking section navigation"] a');
    expect(Array.from(anchors).map(node => node.textContent)).toEqual(["Overview", "Notes", "Documents", "Requests", "History"]);
    for (const anchor of Array.from(anchors)) expect(container.querySelectorAll(anchor.hash)).toHaveLength(1);
    await click("1 cancellation request awaiting action", container.querySelector('[aria-label="Booking activity summary"]')!);
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.instances.at(-1)).toBe(container.querySelector("#booking-cancellations"));
    noActions();
  });

  it("opens the already-mounted editor from read-only details without remounting fields and retains exact save payload", async () => {
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    const originalInput = editor.querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!;
    expect(editor.querySelectorAll("input")).toHaveLength(12);
    expect(container.querySelectorAll('input[placeholder="Client full name"]')).toHaveLength(1);
    await act(async () => container.querySelector<HTMLAnchorElement>('#booking-details a[href="#booking-edit-details"]')!.click());
    expect(editor.open).toBe(true);
    expect(editor.querySelector('input[placeholder="Client full name"]')).toBe(originalInput);
    expect(editor.textContent).toContain("PTS and Orbit references must be unique across bookings");
    await click("Save Details", editor);
    expect(transport.calls["bookings.updateAdminFields"]).toHaveBeenCalledWith({
      bookingId: 71, ptsRef: "PTS-71", topdogRef: "TD-71", crmRef: "ORB-71", destination: "Spain",
      finalSupplierPaymentDate: new Date("2027-05-01"), expectedCommission: 120, grossCost: 2400,
      passengers: 2, numberOfNights: 7, clientName: "Test Traveller", clientEmail: "traveller@example.test",
      departureDate: new Date("2027-06-20"), bookedDate: new Date("2026-12-01"),
    });
  });

  it("preserves shared/internal privacy, unread controls and empty-send disabled conditions", async () => {
    transport.data["notes.getUnreadCountForBooking"] = { count: 1 };
    transport.data["notes.list"] = [
      { id: 1, content: "Visible shared message", isInternal: false, authorId: 3, authorName: "Example Agent", authorRole: "agent", createdAt: "2026-12-02" },
      { id: 2, content: "Private admin note", isInternal: true, authorId: 17, authorName: "Example Admin", authorRole: "admin", createdAt: "2026-12-03" },
    ];
    await mount();
    const notes = container.querySelector("#booking-notes")!;
    expect(notes.textContent).toContain("1 unread message from agent");
    expect(notes.querySelector('[role="tabpanel"][data-state="active"]')!.textContent).toContain("Visible shared message");
    expect(notes.querySelector('[role="tabpanel"][data-state="active"]')!.textContent).not.toContain("Private admin note");
    const sharedInput = notes.querySelector<HTMLTextAreaElement>('textarea[placeholder="Shared message (agent can see this)..."]')!;
    expect(sharedInput.parentElement!.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true);
    await selectTab("Internal (1)");
    const internalPanel = notes.querySelector('[role="tabpanel"][data-state="active"]')!;
    expect(internalPanel.textContent).toContain("Private admin note");
    expect(internalPanel.textContent).toContain("Internal notes are never visible to agents");
    noActions();
    await click("Mark as Read", notes);
    expect(transport.calls["notes.markBookingNotesRead"]).toHaveBeenCalledWith({ bookingId: 71 });
  });

  it("keeps the real task dialog and destructive confirmation accessible once and inert until submission", async () => {
    await mount();
    await click("Create Task", container.querySelector(".portal-page-header")!);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain("Test Traveller");
    noActions();
    await click("Cancel", document.body.querySelector('[role="dialog"]')!);
    const more = Array.from(container.querySelectorAll("summary")).find(node => node.textContent === "More actions")!.parentElement as HTMLDetailsElement;
    await act(async () => { more.open = true; });
    await click("Delete", more);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain("Delete Booking");
    noActions();
  });

  it("retains disabled system-managed commission stages and the required-date guard on manual stage moves", async () => {
    transport.data["bookings.byId"] = { ...booking(), currentStage: "New Booking", finalSupplierPaymentDate: null };
    await mount();
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Booking stage"]')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const options = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    for (const stage of ["Commission Ready for Review", "Commission Claimable", "Commission Claimed", "Commission Due for Payment", "Commission Paid"]) {
      const option = options.find(node => node.textContent?.startsWith(stage))!;
      expect(option, stage).toBeTruthy();
      expect(option.getAttribute("aria-disabled")).toBe("true");
    }
    const addedToPts = options.find(node => node.textContent === "Added to PTS")!;
    expect(addedToPts).toBeTruthy();
    await act(async () => addedToPts.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('Required Details to Move to "Added to PTS"');
    expect(dialog.textContent).toContain("Final Supplier Payment Date");
    expect(Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).some(node => node.disabled)).toBe(true);
    noActions();
  });

  it("retains the existing historic-payment confirmation and does not record payment when opened", async () => {
    await mount();
    await click("Record Historic Commission Paid", container.querySelector('[aria-label="Stage and administrative actions"]')!);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("It does not email the agent or create a payment run");
    expect(dialog.textContent).toContain("private audit note");
    expect(button("Record as Paid", dialog).disabled).toBe(true);
    expect(dialog.querySelector<HTMLInputElement>("#historic-commission-amount")!.value).toBe("120.00");
    noActions();
  });

  it("opens a single original reassignment dialog with its invalid-submit gate intact", async () => {
    await mount();
    await click("Change agent", container.querySelector(".portal-page-header")!);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Change booking agent");
    expect(dialog.textContent).toContain("Example Agent");
    expect(button("Reassign booking", dialog).disabled).toBe(true);
    noActions();
  });

  it("does not expose admin-only header or financial actions to a non-admin role", async () => {
    transport.data["auth.me"] = { id: 18, role: "staff", name: "Example Staff" };
    await mount();
    const header = container.querySelector(".portal-page-header")!;
    for (const label of ["Change agent", "More actions", "Merge", "Delete"]) expect(header.textContent).not.toContain(label);
    const status = container.querySelector('[aria-label="Stage and administrative actions"]')!;
    expect(status.textContent).not.toContain("Record Historic Commission Paid");
    expect(status.textContent).not.toContain("Restore Commission Review");
    expect(button("Create Task", header)).toBeTruthy();
    expect(transport.reads).toHaveBeenCalledWith("bookings.orbitFinancialSyncStatus", { bookingId: 71 }, { enabled: false });
    noActions();
  });

  it("keeps protected Orbit review and missing-payment warnings visible before the secondary editor", async () => {
    transport.data["bookings.byId"] = { ...booking(), finalSupplierPaymentDate: null, currentStage: "Commission Due for Payment" };
    transport.data["bookings.orbitFinancialSyncStatus"] = {
      snapshot: { financialSnapshotAt: "2026-12-03", grossBookingValue: null, marginPct: null, expectedCommission: null },
      events: [{ outcome: "held_for_claim_review", reason: "Protected financial workflow", receivedAt: "2026-12-03" }],
    };
    await mount();
    const status = container.querySelector('[aria-label="Stage and administrative actions"]')!;
    expect(status.textContent).toContain("Payment date missing");
    expect(status.textContent).toContain("Orbit financial update requires review");
    expect(status.textContent).toContain("Gross: —");
    expect(status.textContent).toContain("Expected commission: Unavailable");
    expect(status.textContent).toContain("Protected financial workflow");
    expect(button("Restore Commission Review", status)).toBeTruthy();
    expect(container.querySelector("#booking-edit-details")!.textContent).toContain('Required before moving to "Added to PTS" or later');
    const reads = transport.reads.mock.calls.map(([path]) => path);
    expect(reads).not.toContain("commissionClaims.byBooking");
    expect(transport.reads).toHaveBeenCalledWith("bookings.orbitFinancialSyncStatus", { bookingId: 71 }, { enabled: true });
    noActions();
  });
});
