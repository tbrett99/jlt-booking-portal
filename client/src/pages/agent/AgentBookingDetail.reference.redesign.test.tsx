// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  stage: "Added to PTS",
  ptsRef: "PTS-71" as string | null,
  paymentDate: new Date("2027-05-01") as Date | null,
  mutations: [] as { path: string; input: any }[],
  queries: [] as { path: string; input: any; options: any }[],
  reimbursements: [] as any[],
  toastErrors: [] as string[],
}));
vi.mock("@/components/PortalLayout", () => ({ SidebarGroup: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 2, role: "agent", name: "Agent" } }) }));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useParams: () => ({ id: "71" }),
  useLocation: () => ["/bookings/71", vi.fn()],
}));
vi.mock("sonner", () => ({ toast: { error: (message: string) => transport.toastErrors.push(message), success: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const booking = () => ({
    id: 71, agentId: 3, clientName: "Test Traveller", departureDate: new Date("2027-06-20"),
    currentStage: transport.stage, ptsRef: transport.ptsRef, crmRef: "ORB-71", destination: "Spain",
    passengers: 2, numberOfNights: 7, expectedCommission: "120.00", grossCost: "2400.00",
    fnfVoucherUsed: true, commissionPreAuthorised: false, finalSupplierPaymentDate: transport.paymentDate,
  });
  const node = (path = ""): any => new Proxy(() => undefined, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate") return vi.fn(async () => undefined);
      if (key === "useQuery") return (input: any, options: any) => {
        transport.queries.push({ path, input, options });
        return {
          data: path === "bookings.byId" ? booking() : path === "reimbursements.getByBooking" ? transport.reimbursements :
            path === "commissionClaims.myTopUpRequests" ? [{ id: 1, bookingId: 71, topUpAmountPence: 1000 }] : [],
          isLoading: false, isError: false, refetch: vi.fn(async () => undefined),
        };
      };
      if (key === "useMutation") return () => ({
        isPending: false,
        mutate: (input: any) => transport.mutations.push({ path, input }),
        mutateAsync: async (input: any) => { transport.mutations.push({ path, input }); return {}; },
      });
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});
import AgentBookingDetail from "./AgentBookingDetail";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";

let container: HTMLDivElement;
let root: Root;
async function mount(authority?: any) {
  await act(async () => root.render(authority ? React.createElement(BusinessStaffPortalProvider, { authority, children: React.createElement(AgentBookingDetail) }) : React.createElement(AgentBookingDetail)));
}
function button(text: string, scope: ParentNode = container) {
  const element = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(el => el.textContent?.trim() === text);
  expect(element, `button ${text}`).toBeTruthy();
  return element!;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function before(a: Element, b: Element) { expect(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); }
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("External network forbidden in reference regression"); }));
  transport.stage = "Added to PTS"; transport.ptsRef = "PTS-71"; transport.paymentDate = new Date("2027-05-01");
  transport.mutations = []; transport.queries = []; transport.reimbursements = []; transport.toastErrors = [];
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals();
});

describe("approved agent booking reference composition", () => {
  it("puts traveller identity, discreet references and four summary cards before the 65/35 workspace", async () => {
    await mount();
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Test Traveller");
    const references = container.querySelector('[aria-label="Booking references"]')!;
    const summary = container.querySelector('[aria-label="Booking summary"]')!;
    const main = container.querySelector('main[aria-label="Booking operational workspace"]')!;
    before(references, summary); before(summary, main);
    expect(summary.children).toHaveLength(4);
    for (const label of ["Departure", "Return", "Final supplier payment", "Booking stage"]) expect(summary.textContent).toContain(label);
    expect(summary.textContent).toContain("Not recorded");
    expect(summary.textContent).toContain("01 May 2027");
    expect(main.parentElement?.className).toContain("1.85fr");
    expect(main.className).not.toContain("order-last");
    expect(container.querySelectorAll("form")).toHaveLength(0);
    expect(transport.mutations).toEqual([]);
  });

  it("starts the main column with amber next-step guidance, then anchors, compact details and existing file activity", async () => {
    await mount();
    const main = container.querySelector('main[aria-label="Booking operational workspace"]')!;
    const next = main.querySelector('[aria-label="Your next step"]')!;
    const nav = main.querySelector('nav[aria-label="Booking sections"]')!;
    const details = main.querySelector("#booking-overview")!;
    const activity = main.querySelector('[aria-label="Recent file activity"]')!;
    expect(main.firstElementChild).toBe(next); before(next, nav); before(nav, details); before(details, activity);
    expect(Array.from(nav.querySelectorAll("a")).map(a => a.textContent)).toEqual(["Overview", "Documents", "Requests", "Messages"]);
    for (const label of ["Departure", "Destination", "Passengers (excl. infants)", "Number of Nights"]) expect(details.textContent).toContain(label);
    expect(details.textContent).toContain("Use Orbit for new or recent bookings and customer payments.");
    expect(activity.querySelector("#booking-messages textarea")).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="Send message"]')).toHaveLength(1);
  });

  it("leads the contextual rail with payment-date review handoff and saved progress, ahead of formal booking actions", async () => {
    await mount();
    const rail = container.querySelector('aside[aria-label="Booking actions and commission"]')!;
    const review = rail.querySelector('[aria-label="Value and commission"]')!;
    expect(rail.firstElementChild).toBe(review);
    expect(review.textContent).toContain("01 May 2027");
    expect(review.textContent).toContain("JLT reviews the file before commissions become claimable.");
    expect(review.textContent).toContain("It does not automatically claim commission or trigger a payout.");
    expect(review.textContent).toContain("Booking Progress");
    before(review, button("Request Amendment", rail));
    expect(rail.querySelector('a[href="/bookings/71/amend"]')).toBeTruthy();
    expect(rail.querySelector('a[href="/commissions?tab=top-up&booking=71"]')).toBeTruthy();
    expect(button("+ Generate Link").closest("[hidden]")).toBeTruthy();
    expect(Array.from(container.querySelectorAll("span")).find(el => el.textContent === "Topdog Ref")?.closest("[hidden]")).toBeTruthy();
    expect(transport.queries.slice(0, 7).map(q => q.path)).toEqual(["bookings.byId", "commissionClaims.myTopUpRequests", "notes.list", "amendments.byBooking", "refunds.byBooking", "reimbursements.getByBooking", "bookingDocs.list"]);
    expect(transport.mutations).toEqual([]);
  });

  it("uses the saved claimable stage rather than the supplier date, and keeps the real flight dialog", async () => {
    transport.stage = "Commission Claimable"; await mount();
    expect(container.textContent).toContain("Your commission is ready to claim!");
    expect(container.querySelectorAll('a[href="/commissions"]')).toHaveLength(1);
    await click(button("Flight Ticketing / Cancellation"));
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Test Traveller");
    expect(dialog.querySelector("#requestType")).toBeTruthy();
    expect(dialog.querySelectorAll("form")).toHaveLength(1);
    expect(transport.mutations).toEqual([]);
  });

  it("keeps query and missing-document warnings in the first main section without creating commission claims", async () => {
    transport.stage = "Query"; await mount();
    const next = container.querySelector('[aria-label="Your next step"]')!;
    expect(next.textContent).toContain("Action required on this booking");
    expect(next.textContent).toContain("Query");
    expect(container.textContent).not.toContain("Your commission is ready to claim!");
    expect(transport.mutations).toEqual([]);
  });

  it("preserves PTS editing, the exact date payload and its pending/permission disabled expression", async () => {
    transport.stage = "Creating own PTS file"; await mount();
    const refs = container.querySelector('[aria-label="Booking references"]')!;
    await click(button("Edit", refs));
    expect(refs.querySelectorAll("input")).toHaveLength(2);
    expect(refs.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe("2027-05-01");
    await click(button("Save", refs));
    expect(transport.mutations).toEqual([{ path: "bookings.updatePtsDetails", input: { bookingId: 71, ptsRef: "PTS-71", finalSupplierPaymentDate: new Date("2027-05-01") } }]);
  });

  it("shows a missing supplier date without inventing a review or claimable status", async () => {
    transport.paymentDate = null; await mount();
    const summary = container.querySelector('[aria-label="Booking summary"]')!;
    const review = container.querySelector('[aria-label="Value and commission"]')!;
    expect(summary.textContent).not.toContain("01 May 2027");
    expect(review.textContent).toContain("Not recorded");
    expect(review.textContent).toContain("File status: Added to PTS");
    expect(container.querySelector('a[href="/commissions"]')).toBeNull();
    expect(transport.mutations).toEqual([]);
  });

  it("keeps missing-document evidence requirements and the reimbursement declaration gate", async () => {
    transport.reimbursements = [{ id: 9, supplierName: "Test Supplier", amount: "50.00", status: "pending", docs: [] }];
    await mount();
    expect(container.querySelector('[aria-label="Your next step"]')?.textContent).toContain("Documents needed for your reimbursement");
    const requests = container.querySelector("#booking-request-records")!;
    expect(requests.textContent).toContain("2 documents required");
    expect(requests.querySelector('input[type="file"]')?.getAttribute("accept")).toBe(".pdf,.jpg,.jpeg,.png");
    expect(requests.querySelector('input[type="file"]')?.hasAttribute("multiple")).toBe(true);
    await click(button("Request Additional Reimbursement"));
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Proof of Payment (Banking Screenshot)");
    const continueButton = button("I understand — Continue", dialog);
    expect(continueButton.disabled).toBe(true);
    await click(dialog.querySelector<HTMLElement>('[role="checkbox"]')!);
    expect(continueButton.disabled).toBe(false); await click(continueButton);
    expect(button("Submit Request", requests).disabled).toBe(true);
    expect(transport.mutations).toEqual([]);
  });

  it("does not pre-authorise on mount and preserves the explicit toggle payload", async () => {
    await mount();
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(transport.mutations).toEqual([]); await click(toggle);
    expect(transport.mutations).toEqual([{ path: "bookings.togglePreAuth", input: { bookingId: 71, preAuthorised: true } }]);
  });

  it("retains locked-price warnings, numeric controls and invalid commission validation", async () => {
    await mount();
    const review = container.querySelector('[aria-label="Value and commission"]')!;
    await click(button("Edit", review));
    const inputs = review.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(inputs).toHaveLength(2); expect(inputs[0].min).toBe("0.01"); expect(inputs[1].min).toBe("0");
    expect(review.textContent).toContain("Once saved, this cannot be edited without contacting an admin.");
    await fill(inputs[1], "2400"); await click(button("Save", review));
    expect(transport.toastErrors).toContain("Commission cannot be equal to or greater than the gross selling price");
    expect(transport.mutations).toEqual([]);
  });

  it("keeps cancellation availability and pre-authorisation stage gates exact", async () => {
    transport.stage = "Cancelled"; await mount();
    expect(container.textContent).not.toContain("Booking Progress");
    expect(container.querySelector('a[href="/bookings/71/cancel"]')).toBeNull();
    expect(container.querySelector('a[href="/bookings/71/amend"]')).toBeNull();
    expect(container.querySelector('a[href="/bookings/71/refund"]')).toBeTruthy();
    expect(container.querySelector('[role="switch"]')).toBeNull();
    expect(transport.mutations).toEqual([]);
  });

  it("keeps shared messages live with their original payload and one composer", async () => {
    await mount();
    const composer = container.querySelector<HTMLTextAreaElement>("#booking-messages textarea")!;
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')?.disabled).toBe(true);
    await fill(composer, "Please confirm the itinerary.");
    const send = container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!;
    expect(send.disabled).toBe(false); await click(send);
    expect(transport.mutations).toEqual([{ path: "notes.add", input: { bookingId: 71, content: "Please confirm the itinerary.", isInternal: false } }]);
    expect(container.querySelectorAll("#booking-messages textarea")).toHaveLength(1);
  });

  it("keeps staff read-only guards, no ordinary-agent top-up query, and no flight form", async () => {
    await mount({ managed: true, active: true, membership: { permissions: { viewBookings: true, manageBookings: false } } });
    expect(container.querySelector<HTMLTextAreaElement>("#booking-messages textarea")?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')?.disabled).toBe(true);
    expect(container.querySelector('a[href="/bookings/71/amend"]')).toBeNull();
    expect(transport.queries.find(q => q.path === "commissionClaims.myTopUpRequests")?.options.enabled).toBe(false);
    expect(transport.mutations).toEqual([]);
  });
});
