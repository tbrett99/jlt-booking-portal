// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  states: {} as Record<string, any>,
  reads: vi.fn(),
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  network: vi.fn(() => { throw new Error("Network is forbidden in booking annotation tests"); }),
}));

// The booking page, auth hook, router, business components and UI controls are real.
vi.mock("@/lib/trpc", () => {
  const cache = new Map<string, any>();
  function branch(parts: string[] = []): any {
    const path = parts.join(".");
    if (cache.has(path)) return cache.get(path);
    const node = new Proxy({}, { get(_target, property: string) {
      if (property === "useUtils") return () => branch();
      if (property === "useQuery") return (input?: any, options?: any) => {
        transport.reads(path, input, options);
        return {
          data: options?.enabled === false ? undefined : transport.data[path],
          isLoading: false, isFetching: false, isError: false, error: null,
          refetch: vi.fn(async () => undefined), ...transport.states[path],
        };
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

const admin = { id: 901, name: "Alex Example", role: "admin", email: "alex@example.test" };
const booking = () => ({
  id: 123, agentId: 902, agentName: "Morgan Example", clientName: "Taylor Example", clientEmail: "taylor@example.test",
  currentStage: "Added to PTS", destination: "Spain", passengers: 2, numberOfNights: 7,
  departureDate: "2027-06-20", bookedDate: "2026-12-01", finalSupplierPaymentDate: "2027-05-01",
  ptsRef: "PTS-EXAMPLE-123", crmRef: "ORBIT-EXAMPLE-123", topdogRef: "TD-EXAMPLE-123",
  grossCost: "2400.00", expectedCommission: "120.00", reimbursementsRequired: false,
  orbitMarginPct: null, reducedMarginApproved: false, fnfVoucherUsed: false,
});
const amendment = (overrides: Record<string, any> = {}) => ({
  id: 501, bookingId: 123, agentId: 902, details: "Fictional date change awaiting review",
  status: "pending", pipelineStage: "In Progress", assignedToId: 901, createdAt: "2026-12-15T09:00:00Z", ...overrides,
});
let root: Root;
let container: HTMLDivElement;
let copy: MockInstance<typeof navigator.clipboard.writeText>;

beforeEach(() => {
  vi.clearAllMocks();
  transport.calls = {};
  transport.states = {};
  transport.data = {
    "auth.me": admin,
    "bookings.byId": booking(),
    "users.listAdmins": [admin],
    "notes.getUnreadCountForBooking": { count: 0 },
  };
  window.history.replaceState(null, "", "/bookings/123?from=amendments");
  window.localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount() {
  await act(async () => root.render(<Route path="/bookings/:id"><AdminBookingDetail /></Route>));
}
function noActions() {
  expect(Object.values(transport.calls).every(call => call.mock.calls.length === 0)).toBe(true);
}
function precedes(first: Element | null, second: Element | null) {
  expect(first).toBeTruthy(); expect(second).toBeTruthy();
  expect(first!.compareDocumentPosition(second!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}
function attention() { return container.querySelector('[aria-label="Booking activity summary"]')!; }
function navigation() { return container.querySelector('nav[aria-label="Booking section navigation"]')!; }
async function jump(label: string, scope: ParentNode = attention()) {
  const target = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === label);
  expect(target, label).toBeTruthy();
  await act(async () => target!.click());
}
function expectLastJump(target: Element | null) {
  expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  expect(vi.mocked(HTMLElement.prototype.scrollIntoView).mock.instances.at(-1)).toBe(target);
}

describe("Booking overview annotations — real mounted controls", () => {
  it("keeps identity/references compact, four factual cards smaller and the existing overview first in the rail", async () => {
    await mount();
    const header = container.querySelector(".admin-booking-compact-header")!;
    const refs = header.querySelector('[aria-label="Booking references"]')!;
    expect(header.className).toContain("p-3");
    for (const fact of ["Taylor Example", "Booking #123", "Morgan Example", "Spain", "2 passengers (excl. infants)", "7 nights", "Added to PTS"]) expect(header.textContent).toContain(fact);
    for (const ref of ["PTS-EXAMPLE-123", "ORBIT-EXAMPLE-123", "TD-EXAMPLE-123"]) expect(refs.textContent).toContain(ref);
    expect(header.querySelector<HTMLAnchorElement>('a[href="/amendments/pipeline"]')).toBeTruthy();
    const cards = Array.from(container.querySelectorAll('[aria-label="Booking key dates and values"] > article'));
    expect(cards).toHaveLength(4);
    for (const card of cards) {
      expect(card.className).toContain("py-2"); expect(card.className).not.toContain("p-4");
      expect(card.querySelector("p")!.className).toContain("text-sm");
    }
    expect(cards.map(card => card.querySelector("p")!.textContent)).toEqual(["01 May 2027", "20 Jun 2027", "£2400.00", "£120.00"]);
    precedes(header, attention()); precedes(attention(), cards[0]); precedes(cards[3], navigation());
    const rail = container.querySelector('aside[aria-label="Booking controls and financial context"]')!;
    expect(rail.firstElementChild?.getAttribute("aria-label")).toBe("Booking quick overview");
    expect(container.querySelectorAll('[aria-label="Booking quick overview"]')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="Booking activity summary"]')).toHaveLength(1);
    noActions();
  });

  it("copies the stored PTS and Orbit values with the real copy controls without editing the booking", async () => {
    vi.useFakeTimers();
    await mount();
    const refs = container.querySelector('.admin-booking-compact-header [aria-label="Booking references"]')!;
    for (const [label, value] of [["PTS", "PTS-EXAMPLE-123"], ["Orbit", "ORBIT-EXAMPLE-123"]]) {
      const button = refs.querySelector<HTMLButtonElement>(`button[title="Copy ${label} ref: ${value}"]`)!;
      expect(button).toBeTruthy(); expect(button.disabled).toBe(false);
      await act(async () => button.click());
      expect(copy).toHaveBeenLastCalledWith(value);
    }
    expect(copy).toHaveBeenCalledTimes(2);
    await act(async () => { vi.runOnlyPendingTimers(); });
    noActions();
  });

  it.each([["missing", null], ["empty", ""], ["blank", "  "]])("uses disabled honest placeholders for %s references instead of copying fabricated values", async (_label, value) => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef: value, crmRef: value, topdogRef: null };
    await mount();
    const refs = container.querySelector('.admin-booking-compact-header [aria-label="Booking references"]')!;
    for (const label of ["PTS", "Orbit"]) {
      const button = refs.querySelector<HTMLButtonElement>(`button[aria-label="${label} reference not set"]`)!;
      expect(button.disabled).toBe(true); expect(button.textContent).toBe("Not set");
      await act(async () => button.click());
    }
    expect(refs.textContent).not.toContain("Topdog"); expect(copy).not.toHaveBeenCalled(); noActions();
  });

  it("shows the authorized receipt count by navigation, not an estimate from all shared/internal messages", async () => {
    transport.data["notes.getUnreadCountForBooking"] = { count: 2 };
    transport.data["notes.list"] = [
      { id: 1, bookingId: 123, content: "Unread agent reply", isInternal: false, authorId: 902, authorName: "Morgan Example", authorRole: "agent", isReadByAdmin: false, createdAt: "2026-12-15T09:00:00Z" },
      { id: 2, bookingId: 123, content: "Already read agent reply", isInternal: false, authorId: 902, authorName: "Morgan Example", authorRole: "agent", isReadByAdmin: true, createdAt: "2026-12-14T09:00:00Z" },
      { id: 3, bookingId: 123, content: "Private admin note", isInternal: true, authorId: 901, authorName: "Alex Example", authorRole: "admin", isReadByAdmin: false, createdAt: "2026-12-14T08:00:00Z" },
      { id: 4, bookingId: 123, content: "Another unread agent reply", isInternal: false, authorId: 902, authorName: "Morgan Example", authorRole: "agent", isReadByAdmin: false, createdAt: "2026-12-15T10:00:00Z" },
    ];
    await mount();
    const badge = navigation().querySelector('[aria-label="2 unread agent messages"]')!;
    expect(badge.textContent).toBe("2 unread"); expect(badge.getAttribute("aria-live")).toBe("polite");
    expect(transport.reads).toHaveBeenCalledWith("notes.getUnreadCountForBooking", { bookingId: 123 }, { enabled: true });
    const notesLink = navigation().querySelector<HTMLAnchorElement>('a[href="#booking-notes"]')!;
    await act(async () => notesLink.click());
    expect(container.querySelector("#booking-notes")!.textContent).toContain("2 unread messages from agent");
    const sharedPanel = container.querySelector('#booking-notes [role="tabpanel"][data-state="active"]')!;
    expect(sharedPanel.textContent).toContain("Unread agent reply"); expect(sharedPanel.textContent).not.toContain("Private admin note");
    noActions();
  });

  it("does not render a fake zero notification when a real successful count is zero", async () => {
    await mount();
    expect(navigation().querySelector('a[href="#booking-notes"]')!.textContent?.trim()).toBe("Notes");
    expect(navigation().textContent).not.toContain("0 unread");
    expect(container.querySelector("#booking-notes")!.textContent).not.toContain("Mark as Read");
    noActions();
  });

  it.each([
    ["loading", undefined, { isLoading: true, isFetching: true }, "Checking unread…"],
    ["missing response", undefined, {}, "Unread unavailable"],
    ["error", undefined, { isError: true, error: new Error("Fictional read error") }, "Unread unavailable"],
    ["stale zero on error", { count: 0 }, { isError: true }, "Unread unavailable"],
    ["stale positive on error", { count: 3 }, { isError: true }, "Unread unavailable"],
    ["invalid count", { count: -1 }, {}, "Unread unavailable"],
  ])("does not fabricate a count during %s", async (_label, data, state, text) => {
    transport.data["notes.getUnreadCountForBooking"] = data;
    transport.states["notes.getUnreadCountForBooking"] = state;
    await mount();
    const notesLink = navigation().querySelector('a[href="#booking-notes"]')!;
    expect(notesLink.textContent).toContain(text); expect(notesLink.textContent).not.toMatch(/\d+ unread/);
    expect(container.querySelector("#booking-notes")!.textContent).not.toContain("Mark as Read");
    expect(container.querySelector('[aria-label="Booking quick overview"]')!.textContent).toContain(text);
    noActions();
  });

  it.each(["admin", "super_admin"])("retains existing Topdog admin visibility and the authorized unread gate for %s", async role => {
    transport.data["auth.me"] = { ...admin, role };
    await mount();
    expect(container.querySelector('.admin-booking-compact-header [aria-label="Booking references"]')!.textContent).toContain("TD-EXAMPLE-123");
    expect(transport.reads).toHaveBeenCalledWith("notes.getUnreadCountForBooking", { bookingId: 123 }, { enabled: true });
    noActions();
  });

  it("does not expose a privileged unread notification or new Topdog identity reference to a non-admin", async () => {
    transport.data["auth.me"] = { ...admin, role: "staff" };
    transport.data["notes.getUnreadCountForBooking"] = { count: 7 };
    await mount();
    const header = container.querySelector(".admin-booking-compact-header")!;
    expect(header.querySelector('[aria-label="Booking references"]')!.textContent).not.toContain("Topdog");
    expect(header.textContent).not.toContain("More actions"); expect(header.textContent).not.toContain("Change agent");
    expect(navigation().querySelector('a[href="#booking-notes"]')!.textContent?.trim()).toBe("Notes");
    expect(transport.reads).toHaveBeenCalledWith("notes.getUnreadCountForBooking", { bookingId: 123 }, { enabled: false });
    expect(transport.reads).toHaveBeenCalledWith("bookings.orbitFinancialSyncStatus", { bookingId: 123 }, { enabled: false });
    noActions();
  });

  it("lifts outstanding amendments using the existing pipeline source of truth and jumps to the unchanged original controls", async () => {
    transport.data["amendments.byBooking"] = [amendment(), amendment({ id: 502, pipelineStage: "Actioned", status: "pending" })];
    await mount();
    expect(attention().textContent).toContain("1 outstanding amendment"); expect(attention().textContent).not.toContain("2 outstanding");
    precedes(attention(), container.querySelector("#booking-details"));
    await jump("1 outstanding amendment"); expectLastJump(container.querySelector("#booking-amendments"));
    const overview = container.querySelector('[aria-label="Booking quick overview"]')!;
    await jump("Amendments1 awaiting action", overview); expectLastJump(container.querySelector("#booking-amendments"));
    const original = container.querySelector("#booking-amendments")!;
    expect(original.textContent).toContain("Fictional date change awaiting review"); expect(original.querySelectorAll('[role="combobox"]')).toHaveLength(4);
    expect(Array.from(original.querySelectorAll("button")).filter(node => node.textContent?.trim() === "Message agent")).toHaveLength(2);
    noActions();
  });

  it("does not label actioned legacy-pending amendments as outstanding or hide their records", async () => {
    transport.data["amendments.byBooking"] = [amendment({ pipelineStage: "Actioned", status: "pending" })];
    await mount();
    expect(attention().textContent).not.toContain("1 outstanding amendment");
    expect(container.querySelector('[aria-label="Booking quick overview"]')!.textContent).toContain("1 recorded");
    expect(container.querySelector("#booking-amendments")!.textContent).toContain("Fictional date change awaiting review");
    noActions();
  });

  it("lifts real cancellation/refund/reimbursement requests and leaves all navigation and record targets reachable", async () => {
    transport.data["cancellations.byBooking"] = [{ id: 601, bookingId: 123, status: "pending", confirmedAt: "2026-12-15T10:00:00Z" }];
    transport.data["refunds.byBookingAdmin"] = [{ id: 602, bookingId: 123, status: "pending", pipelineStage: "Refund Received in JLT", createdAt: "2026-12-15T10:00:00Z", amount: "50.00" }];
    transport.data["reimbursements.getByBooking"] = [{ id: 603, bookingId: 123, status: "pending", supplierName: "Fictional Supplier", amount: "80.00", createdAt: "2026-12-15T10:00:00Z", docs: [] }];
    await mount();
    for (const [label, id] of [["1 cancellation request awaiting action", "booking-cancellations"], ["1 outstanding refund", "booking-refunds"], ["1 reimbursement to process", "booking-reimbursements"]]) {
      await jump(label); expectLastJump(container.querySelector(`#${id}`));
    }
    const anchors = Array.from(navigation().querySelectorAll<HTMLAnchorElement>("a"));
    expect(anchors.map(anchor => anchor.hash)).toEqual(["#booking-details", "#booking-notes", "#booking-documents", "#booking-requests", "#booking-history"]);
    for (const anchor of anchors) expect(container.querySelectorAll(anchor.hash)).toHaveLength(1);
    expect(container.querySelector("#booking-cancellations")!.textContent).toContain("Action request");
    noActions();
  });

  it("shows the existing protected Orbit review and payment-date attention near identity without changing financial data or claims", async () => {
    transport.data["bookings.byId"] = { ...booking(), currentStage: "Commission Due for Payment", finalSupplierPaymentDate: null };
    transport.data["bookings.orbitFinancialSyncStatus"] = {
      snapshot: { financialSnapshotAt: "2026-12-15T11:00:00Z", grossBookingValue: "2500.00", marginPct: "10.00", expectedCommission: "125.00" },
      events: [{ outcome: "held_for_claim_review", reason: "Fictional protected financial workflow", receivedAt: "2026-12-15T11:01:00Z" }],
    };
    await mount();
    expect(attention().textContent).toContain("Orbit financial update requires review");
    expect(attention().textContent).toContain("Payment date missing");
    precedes(attention(), navigation());
    await jump("Orbit financial update requires review"); expectLastJump(container.querySelector("#booking-review"));
    const review = container.querySelector("#booking-review")!;
    expect(review.textContent).toContain("Fictional protected financial workflow");
    expect(review.textContent).toContain("Gross: £2500.00"); expect(review.textContent).toContain("Expected commission: £125.00");
    expect(container.querySelector('[aria-label="Booking key dates and values"]')!.textContent).toContain("£120.00");
    expect(transport.reads.mock.calls.map(([path]) => path)).not.toContain("commissionClaims.byBooking");
    noActions();
  });
});
