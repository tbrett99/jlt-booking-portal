// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  stage: "Added to PTS",
  mutations: [] as { path: string; input: any }[],
  queries: [] as { path: string; input: any; options: any }[],
}));
vi.mock("@/components/PortalLayout", () => ({ SidebarGroup: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: 2, role: "agent", name: "Agent" } }) }));
vi.mock("wouter", () => ({
  Link: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
  useParams: () => ({ id: "71" }),
  useLocation: () => ["/bookings/71", vi.fn()],
}));
vi.mock("@/lib/trpc", () => {
  const booking = () => ({ id: 71, agentId: 3, clientName: "Test Traveller", departureDate: new Date("2027-06-20"),
    currentStage: mock.stage, ptsRef: "PTS-71", crmRef: "ORB-71", destination: "Spain", passengers: 2,
    numberOfNights: 7, expectedCommission: "120.00", grossCost: "2400.00", fnfVoucherUsed: true,
    commissionPreAuthorised: false, finalSupplierPaymentDate: new Date("2027-05-01") });
  const node = (path = ""): any => new Proxy(() => undefined, {
    get: (_target, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate") return vi.fn(async () => undefined);
      if (key === "useQuery") return (input: any, options: any) => {
        mock.queries.push({ path, input, options });
        return { data: path === "bookings.byId" ? booking() : path === "bookings.myBookings" ? [booking()] :
          path === "commissionClaims.myTopUpRequests" ? [{ id: 1, bookingId: 71, topUpAmountPence: 1000 }] :
          path === "crm.agentCrm.getMyProfile" ? { orbitEnabled: false } : [], isLoading: false, isError: false,
          refetch: vi.fn(async () => undefined) };
      };
      if (key === "useMutation") return () => ({ isPending: false,
        mutate: (input: any) => mock.mutations.push({ path, input }),
        mutateAsync: async (input: any) => { mock.mutations.push({ path, input }); return {}; },
      });
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});
import AgentBookingDetail from "./AgentBookingDetail";
import AgentBookings from "./AgentBookings";
import AmendmentForm from "./AmendmentForm";
import CancellationForm from "./CancellationForm";

let container: HTMLDivElement;
let root: Root;
async function render(Page: React.ComponentType) { await act(async () => root.render(React.createElement(Page))); }
function button(text: string, scope: ParentNode = container) {
  const result = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(el => el.textContent?.trim() === text);
  expect(result, `button ${text}`).toBeTruthy(); return result!;
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in booking layout tests"); }));
  mock.stage = "Added to PTS"; mock.mutations = []; mock.queries = [];
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); expect(fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals();
});

describe("bookings layout correction", () => {
  it("groups travel facts, operational records, next actions and commission review without promoting the payment date", async () => {
    await render(AgentBookingDetail);
    expect(container.querySelectorAll("h1")).toHaveLength(1);
    expect(container.querySelector("h1")?.textContent).toBe("Test Traveller");
    const facts = container.querySelector('[aria-label="Travel facts"]')!;
    for (const label of ["Departure", "Destination", "Passengers (excl. infants)", "Number of Nights"]) expect(facts.textContent).toContain(label);
    const rail = container.querySelector('aside[aria-label="Booking actions and commission"]')!;
    expect(rail.textContent).toContain("Commission review");
    expect(rail.querySelector('a[href="/bookings/71/amend"]')).toBeTruthy();
    expect(rail.querySelector('a[href="/commissions?tab=top-up&booking=71"]')).toBeTruthy();
    expect(container.textContent).not.toContain("Your commission is ready to claim!");
    expect(container.textContent).toContain("It does not automatically claim commission or trigger a payout.");
    expect(container.querySelector('[aria-label="Booking operational workspace"] #booking-messages textarea')).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="Send message"]')).toHaveLength(1);
    expect(button("+ Generate Link").closest("[hidden]")).toBeTruthy();
    expect(mock.mutations).toEqual([]);
  });

  it("uses saved claimable stage, not a date inference, and keeps the real flight form action", async () => {
    mock.stage = "Commission Claimable"; await render(AgentBookingDetail);
    expect(container.textContent).toContain("Your commission is ready to claim!");
    await act(async () => button("Flight Ticketing / Cancellation").click());
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain("Test Traveller");
    expect(mock.mutations).toEqual([]);
  });

  it("puts portal actions before search and request options beside the working area while keeping historic registration at the bottom", async () => {
    await render(AgentBookings);
    const main = container.querySelector('main[aria-label="Booking working area"]')!;
    expect(main.firstElementChild?.textContent).toContain("Your portal actions");
    expect(main.lastElementChild?.textContent).toContain("Find a booking");
    // Max's 15 December space-use correction moves this navigation above the queue.
    const rail = container.querySelector('section[aria-label="Request options"]')!;
    expect(rail.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main.parentElement?.classList.contains("portal-v2-workspace-single")).toBe(true);
    for (const href of ["/request-amendment", "/flight-requests", "/cancel-booking"]) expect(rail.querySelector(`a[href="${href}"]`)).toBeTruthy();
    const page = container.querySelector("[data-portal-route-content]")!;
    expect(page.lastElementChild?.querySelector('a[href="/bookings/new"]')).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="Search my bookings"]')).toHaveLength(1);
  });

  it("keeps type selection, supplier references and one amendment form live", async () => {
    await render(AmendmentForm);
    expect(container.querySelectorAll("form")).toHaveLength(1);
    const choice = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(el => el.textContent?.includes("Change Cost"))!;
    await act(async () => choice.click());
    const detail = container.querySelector('section[aria-label="2. Amendment details"]')!;
    expect(detail.textContent).toContain("Supplier Reference");
    expect(detail.textContent).toContain("describe the change required");
    expect(detail.textContent).toContain("New NET amount due (£)");
    expect(detail.textContent).toContain("excluding any payments already made");
    expect(detail.textContent).not.toContain("You do not need to enter supplier prices here");
    expect(detail.querySelector('input[inputmode="decimal"]')).toBeTruthy();
    expect(detail.querySelectorAll('input[type="number"]')).toHaveLength(0);
    expect(button("Submit Amendment").closest("form")).toBeTruthy();
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(mock.mutations).toEqual([]);
  });

  it("keeps supplier confirmation adjacent to the gated cancellation submit and retains its payload", async () => {
    await render(CancellationForm);
    const section = container.querySelector('section[aria-label="2. Confirm and notify JLT"]')!;
    expect(button("Submit Cancellation Request", section).disabled).toBe(true);
    const checkbox = section.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => checkbox.click());
    expect(button("Submit Cancellation Request", section).disabled).toBe(false);
    await act(async () => section.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(mock.mutations).toEqual([{ path: "cancellations.submit", input: { bookingId: 71, supplierCancellationConfirmed: true } }]);
  });
});
