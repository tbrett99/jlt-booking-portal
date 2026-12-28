// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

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
function onlyDetailsSave() {
  expect(transport.calls["bookings.updateAdminFields"]).toHaveBeenCalledTimes(1);
  for (const [path, call] of Object.entries(transport.calls)) {
    if (path !== "bookings.updateAdminFields") expect(call, `unexpected mutation: ${path}`).not.toHaveBeenCalled();
  }
}
function headerEditAnchor(text: "Edit booking" | "Edit references") {
  const header = container.querySelector(".portal-page-header")!;
  const matches = Array.from(header.querySelectorAll<HTMLAnchorElement>("a")).filter(node => node.textContent?.trim() === text);
  expect(matches, `visible header anchor: ${text}`).toHaveLength(1);
  const anchor = matches[0];
  expect(anchor.closest("[hidden], [aria-hidden=true], details:not([open])")).toBeNull();
  expect(anchor.getAttribute("href")).toBe(text === "Edit booking" ? "#booking-edit-details" : "#booking-edit-references");
  return anchor;
}
async function openFromHeader(text: "Edit booking" | "Edit references") {
  await act(async () => {
    headerEditAnchor(text).click();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}
function overviewAnchor() {
  const anchors = Array.from(container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Booking section navigation"] a'));
  const matches = anchors.filter(node => node.textContent?.trim() === "Overview");
  expect(matches).toHaveLength(1);
  expect(matches[0].getAttribute("href")).toBe("#booking-edit-details");
  return matches[0];
}
async function openFromOverview() {
  await act(async () => {
    overviewAnchor().click();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}
function referenceInput(id: string, label: string) {
  expect(container.querySelectorAll(`#${id}`)).toHaveLength(1);
  const input = container.querySelector<HTMLInputElement>(`#${id}`)!;
  expect(input.tagName).toBe("INPUT");
  expect(input.disabled).toBe(false);
  expect(input.readOnly).toBe(false);
  const associatedLabel = container.querySelector<HTMLLabelElement>(`label[for="${id}"]`)!;
  expect(associatedLabel, `associated label: ${label}`).toBeTruthy();
  expect(associatedLabel.textContent).toContain(label);
  expect(associatedLabel.control).toBe(input);
  expect(input.closest("#booking-edit-references")).toBeTruthy();
  return input;
}
async function inputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));
  expect(input.value).toBe(value);
}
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
  it.each(["admin", "super_admin"])("shows booking-only remittance downloads in the financial rail for %s without writing", async (role) => {
    transport.data["auth.me"] = { id: 17, name: "Example Admin", role, email: "admin@example.test" };
    transport.data["remittance.getBookingCopies"] = {
      items: [{ id: 501, batchName: "December remittance", weekOf: new Date("2026-12-18T00:00:00Z"),
        ptsRef: "PTS-71", clientName: "Saved Traveller", agentName: "Saved Payee", remit80: "75.00",
        currency: "GBP", pushedToAgent: true, pushedAt: new Date("2026-12-18T12:00:00Z") }],
      nextCursor: null,
    };
    await mount();
    const rail = container.querySelector('aside[aria-label="Booking controls and financial context"]')!;
    const panel = container.querySelector("#booking-remittances")!;
    expect(panel).toBeTruthy();
    expect(rail.contains(panel)).toBe(true);
    expect(panel.textContent).toContain("December remittance");
    expect(panel.textContent).toContain("PTS-71");
    expect(button("Download PDF", panel)).toBeTruthy();
    precedes(container.querySelector("#booking-review")!, panel);
    precedes(panel, container.querySelector("#booking-history")!);
    const reads = transport.reads.mock.calls.filter(([path]) => path === "remittance.getBookingCopies");
    expect(reads.length).toBeGreaterThan(0);
    for (const [, input] of reads) expect(input.bookingId).toBe(71);
    expect(transport.reads.mock.calls.some(([path]) => ["remittance.getJaninesView", "remittance.getAgentView"].includes(path))).toBe(false);
    noActions();
  });

  it("does not mount admin remittance copies for an agent", async () => {
    transport.data["auth.me"] = { id: 3, name: "Example Agent", role: "agent", email: "agent@example.test" };
    await mount();
    expect(container.querySelector("#booking-remittances")).toBeNull();
    expect(transport.reads.mock.calls.some(([path]) => path === "remittance.getBookingCopies")).toBe(false);
    noActions();
  });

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

  it.each(["admin", "super_admin"])("shows the original true pre-authorisation as an informational header badge for %s without changing status or writing", async (role) => {
    transport.data["auth.me"] = { id: 17, name: "Example Admin", role, email: "admin@example.test" };
    const originalBooking = { ...booking(), commissionPreAuthorised: true };
    transport.data["bookings.byId"] = originalBooking;
    await mount();
    const header = container.querySelector(".portal-page-header")!;
    const badges = container.querySelectorAll('[aria-label="Commission pre-authorised"]');
    expect(badges).toHaveLength(1);
    const badge = badges[0];
    expect(header.contains(badge)).toBe(true);
    expect(badge.textContent?.trim()).toBe("Pre-authorised");
    expect(badge.previousElementSibling!.textContent).toBe("Added to PTS");
    expect(badge.closest("button,a,[role=button],details")).toBeNull();
    expect(badge.closest("[hidden], [aria-hidden=true]")).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Booking stage"]')!.textContent).toBe("Added to PTS");
    expect(transport.data["bookings.byId"]).toEqual(originalBooking);
    expect(transport.reads.mock.calls.map(([path]) => path)).not.toContain("commissionClaims.byBooking");
    noActions();
  });

  it.each([
    ["admin", "false", false], ["admin", "missing", undefined],
    ["super_admin", "false", false], ["super_admin", "missing", undefined],
    ["agent", "true", true], ["agent", "false", false], ["agent", "missing", undefined],
  ])("hides the informational pre-authorisation badge for %s with an original %s flag", async (role, _label, commissionPreAuthorised) => {
    transport.data["auth.me"] = { id: 17, name: "Example User", role, email: "user@example.test" };
    const originalBooking = commissionPreAuthorised === undefined ? booking() : { ...booking(), commissionPreAuthorised };
    transport.data["bookings.byId"] = originalBooking;
    await mount();
    const header = container.querySelector(".portal-page-header")!;
    expect(container.querySelector('[aria-label="Commission pre-authorised"]')).toBeNull();
    expect(header.textContent).not.toContain("Pre-authorised");
    expect(header.textContent).toContain("Added to PTS");
    expect(transport.data["bookings.byId"]).toEqual(originalBooking);
    noActions();
  });

  it("updates the badge on a same-booking true-to-false refresh without remounting the collapsed editor, losing drafts or adding queries and writes", async () => {
    transport.data["bookings.byId"] = { ...booking(), commissionPreAuthorised: true };
    await mount();
    expect(container.querySelector('[aria-label="Commission pre-authorised"]')).toBeTruthy();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    const client = editor.querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!;
    const pts = referenceInput("booking-edit-pts-ref", "PTS Ref");
    const status = container.querySelector('[aria-label="Stage and administrative actions"]')!;
    const statusBefore = status.textContent;
    await inputValue(client, "Unsaved refreshed Traveller");
    await inputValue(pts, "PTS-refresh-draft");
    await act(async () => editor.querySelector("summary")!.click());
    expect(editor.open).toBe(false);
    const querySignatures = () => Array.from(new Set(transport.reads.mock.calls.map(call => JSON.stringify(call)))).sort();
    const queriesBefore = querySignatures();
    const refreshedBooking = { ...booking(), commissionPreAuthorised: false };
    transport.data["bookings.byId"] = refreshedBooking;
    await mount();
    expect(container.querySelector('[aria-label="Commission pre-authorised"]')).toBeNull();
    expect(container.querySelector(".portal-page-header")!.textContent).not.toContain("Pre-authorised");
    expect(container.querySelector("#booking-edit-details")).toBe(editor);
    expect(editor.open).toBe(false);
    expect(editor.querySelector('input[placeholder="Client full name"]')).toBe(client);
    expect(editor.querySelector("#booking-edit-pts-ref")).toBe(pts);
    expect(client.value).toBe("Unsaved refreshed Traveller");
    expect(pts.value).toBe("PTS-refresh-draft");
    expect(status.textContent).toBe(statusBefore);
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Booking stage"]')!.textContent).toBe("Added to PTS");
    expect(transport.data["bookings.byId"]).toEqual(refreshedBooking);
    expect(querySignatures()).toEqual(queriesBefore);
    expect(queriesBefore.some(query => query.includes("commissionClaims.byBooking"))).toBe(false);
    noActions();
    await openFromOverview();
    expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
    expect(container.querySelector("#booking-edit-details")).toBe(editor);
    expect(editor.open).toBe(true);
    expect(client.value).toBe("Unsaved refreshed Traveller");
    expect(pts.value).toBe("PTS-refresh-draft");
    expect(status.textContent).toBe(statusBefore);
    expect(querySignatures()).toEqual(queriesBefore);
    noActions();
  });

  it("opens a fresh native editor by default when the real route navigates to a different booking", async () => {
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    expect(editor.open).toBe(true);
    await act(async () => editor.querySelector("summary")!.click());
    expect(editor.open).toBe(false);
    transport.data["bookings.byId"] = { ...booking(), id: 72, clientName: "Next Traveller" };
    await act(async () => {
      window.history.pushState(null, "", "/admin/bookings/72");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    const nextEditor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    expect(nextEditor).toBeTruthy();
    expect(nextEditor).not.toBe(editor);
    expect(nextEditor.open).toBe(true);
    expect(nextEditor.tagName).toBe("DETAILS");
    expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
    expect(container.querySelector('main[aria-label="Booking operational workspace"]')!.firstElementChild).toBe(nextEditor);
    expect(container.querySelector("h1")!.textContent).toBe("Next Traveller");
    expect(container.querySelector(".portal-page-header")!.textContent).toContain("Booking #72");
    expect(transport.reads).toHaveBeenCalledWith("bookings.byId", { id: 72 }, undefined);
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
    expect(container.querySelector("#booking-details")).toBeNull();
    expect(container.querySelector('a[href="#booking-details"]')).toBeNull();
    const notes = main.querySelector("#booking-notes")!;
    const docs = main.querySelector("#booking-documents")!;
    const requests = main.querySelector("#booking-requests")!;
    expect(notes.textContent).toContain("Notes & messages");
    expect(notes.querySelectorAll('[role="tab"]')).toHaveLength(2);
    precedes(notes, docs); precedes(docs, requests);
    const status = rail.querySelector('[aria-label="Stage and administrative actions"]')!;
    const attention = container.querySelector('[aria-label="Booking activity summary"]')!;
    const overview = rail.querySelector('[aria-label="Booking quick overview"]')!;
    const history = rail.querySelector("#booking-history")!;
    const editor = main.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    precedes(container.querySelector(".portal-page-header")!, attention);
    precedes(attention, container.querySelector('[aria-label="Booking key dates and values"]')!);
    precedes(attention, main); precedes(overview, status); precedes(status, history); precedes(editor, notes);
    expect(main.firstElementChild).toBe(editor);
    expect(editor.tagName).toBe("DETAILS");
    expect(editor.querySelectorAll("input")).toHaveLength(12);
    expect(editor.textContent).toContain("Passengers (excl. infants)");
    expect(editor.nextElementSibling).toBe(notes);
    expect(rail.querySelector("#booking-edit-details")).toBeNull();
    expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
    expect(status.textContent).toContain("Commission review & booking status");
    expect(history.textContent).toContain("Recent activity");
    expect(editor.open).toBe(true);
    noActions();
  });

  it("keeps all five native section anchors and the existing attention jump contract reachable without transport writes", async () => {
    transport.data["cancellations.byBooking"] = [{ id: 8, status: "pending", confirmedAt: "2026-12-02" }];
    await mount();
    const anchors = container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Booking section navigation"] a');
    expect(Array.from(anchors).map(node => node.textContent)).toEqual(["Overview", "Notes", "Documents", "Requests", "History"]);
    for (const anchor of Array.from(anchors)) expect(container.querySelectorAll(anchor.hash)).toHaveLength(1);
    expect(overviewAnchor()).toBe(anchors[0]);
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
    expect(editor.open).toBe(true);
    await act(async () => editor.querySelector("summary")!.click());
    expect(editor.open).toBe(false);
    await openFromOverview();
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

  it.each([
    ["admin", "empty", ""],
    ["admin", "missing", null],
    ["super_admin", "whitespace", "   "],
  ])("shows both native header edit anchors for %s when the PTS reference is %s", async (role, _label, ptsRef) => {
    transport.data["auth.me"] = { id: 17, name: "Example Admin", role, email: "admin@example.test" };
    transport.data["bookings.byId"] = { ...booking(), ptsRef };
    await mount();
    const header = container.querySelector(".portal-page-header")!;
    expect(header.querySelector<HTMLButtonElement>('[aria-label="PTS reference not set"]')!.disabled).toBe(true);
    expect(headerEditAnchor("Edit booking")).toBeTruthy();
    const editReferences = headerEditAnchor("Edit references");
    expect(editReferences.parentElement!.querySelector("dl")).toBeTruthy();
    expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
    expect(container.querySelectorAll("#booking-edit-references")).toHaveLength(1);
    expect(container.querySelector<HTMLDetailsElement>("#booking-edit-details")!.open).toBe(true);
    noActions();
  });

  it.each(["Edit booking", "Edit references"] as const)("opens the same single native editor from %s and focuses an accessible target field without scrolling", async (text) => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef: "" };
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    const references = editor.querySelector<HTMLElement>("#booking-edit-references")!;
    const originalInputs = Array.from(editor.querySelectorAll("input"));
    expect(editor.open).toBe(true);
    await act(async () => editor.querySelector("summary")!.click());
    expect(editor.open).toBe(false);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const animationFrame = vi.spyOn(window, "requestAnimationFrame");
    await openFromHeader(text);
    expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
    expect(container.querySelector("#booking-edit-details")).toBe(editor);
    expect(editor.open).toBe(true);
    expect(Array.from(editor.querySelectorAll("input"))).toEqual(originalInputs);
    expect(originalInputs).toHaveLength(12);
    expect(editor.querySelectorAll('section[aria-label="Customer and travel fields"]')).toHaveLength(1);
    expect(references.getAttribute("aria-label")).toBe("References and financial review fields");
    expect(referenceInput("booking-edit-pts-ref", "PTS Ref").value).toBe("");
    expect(referenceInput("booking-edit-orbit-ref", "Orbit Ref").value).toBe("ORB-71");
    expect(referenceInput("booking-edit-topdog-ref", "Topdog Ref").value).toBe("TD-71");
    const firstInput = (text === "Edit booking" ? editor : references).querySelector("input")!;
    expect(document.activeElement).toBe(firstInput);
    expect(animationFrame).toHaveBeenCalled();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(focus.mock.instances.at(-1)).toBe(firstInput);
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    noActions();
  });

  it("retains unsaved reference and customer drafts through native collapse and every existing editor entry point", async () => {
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    const summary = editor.querySelector("summary")!;
    const client = editor.querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!;
    const pts = referenceInput("booking-edit-pts-ref", "PTS Ref");
    const orbit = referenceInput("booking-edit-orbit-ref", "Orbit Ref");
    const topdog = referenceInput("booking-edit-topdog-ref", "Topdog Ref");
    await openFromHeader("Edit references");
    for (const [input, draft] of [[pts, "PTS-draft"], [orbit, "ORB-draft"], [topdog, "TD-draft"], [client, "Unsaved Traveller"]] as const) {
      await inputValue(input, draft);
    }
    for (const entry of ["Edit booking", "Edit references", "Overview"] as const) {
      await act(async () => summary.click());
      expect(editor.open).toBe(false);
      if (entry === "Overview") {
        await openFromOverview();
      } else {
        await openFromHeader(entry);
      }
      expect(editor.open).toBe(true);
      expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
      for (const [input, draft] of [[pts, "PTS-draft"], [orbit, "ORB-draft"], [topdog, "TD-draft"], [client, "Unsaved Traveller"]] as const) {
        expect(editor.contains(input)).toBe(true);
        expect(editor.querySelector(input === client ? 'input[placeholder="Client full name"]' : `#${input.id}`)).toBe(input);
        expect(input.value).toBe(draft);
      }
    }
    noActions();
  });

  it.each([["adds", ""], ["changes", "PTS-71"]])("%s PTS and changes all three references with the exact original updateAdminFields payload and no other writes", async (_label, ptsRef) => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef };
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    const inputsBefore = Array.from(editor.querySelectorAll<HTMLInputElement>("input")).map(input => [input, input.value] as const);
    await openFromHeader("Edit references");
    await inputValue(referenceInput("booking-edit-pts-ref", "PTS Ref"), "PTS-NEW-71");
    await inputValue(referenceInput("booking-edit-orbit-ref", "Orbit Ref"), "ORB-NEW-71");
    await inputValue(referenceInput("booking-edit-topdog-ref", "Topdog Ref"), "TD-NEW-71");
    for (const [input, value] of inputsBefore) {
      if (!["booking-edit-pts-ref", "booking-edit-orbit-ref", "booking-edit-topdog-ref"].includes(input.id)) expect(input.value).toBe(value);
    }
    noActions();
    await click("Save Details", editor);
    expect(transport.calls["bookings.updateAdminFields"].mock.calls).toEqual([[{
      bookingId: 71, ptsRef: "PTS-NEW-71", topdogRef: "TD-NEW-71", crmRef: "ORB-NEW-71", destination: "Spain",
      finalSupplierPaymentDate: new Date("2027-05-01"), expectedCommission: 120, grossCost: 2400,
      passengers: 2, numberOfNights: 7, clientName: "Test Traveller", clientEmail: "traveller@example.test",
      departureDate: new Date("2027-06-20"), bookedDate: new Date("2026-12-01"),
    }]]);
    expect(transport.data["bookings.byId"]).toEqual({ ...booking(), ptsRef });
    onlyDetailsSave();
  });

  it("keeps reference opening, focusing and drafting inert for stage, messages, payment and commission operations", async () => {
    transport.data["notes.list"] = [{ id: 1, content: "Existing shared message", isInternal: false, authorId: 3, authorName: "Example Agent", authorRole: "agent", createdAt: "2026-12-02" }];
    await mount();
    const status = container.querySelector('[aria-label="Stage and administrative actions"]')!;
    const statusBefore = status.textContent;
    const cardsBefore = container.querySelector('[aria-label="Booking key dates and values"]')!.textContent;
    const notes = container.querySelector("#booking-notes")!;
    const shared = notes.querySelector<HTMLTextAreaElement>('textarea[placeholder="Shared message (agent can see this)..."]')!;
    await inputValue(shared, "Unsent shared draft");
    for (const entry of ["Edit booking", "Edit references"] as const) await openFromHeader(entry);
    const pts = referenceInput("booking-edit-pts-ref", "PTS Ref");
    await inputValue(pts, "Unsaved PTS");
    await act(async () => pts.focus({ preventScroll: true }));
    expect(shared.value).toBe("Unsent shared draft");
    expect(notes.textContent).toContain("Existing shared message");
    expect(status.textContent).toBe(statusBefore);
    expect(container.querySelector('[aria-label="Booking key dates and values"]')!.textContent).toBe(cardsBefore);
    expect(transport.data["bookings.byId"]).toEqual(booking());
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    for (const path of ["bookings.updateAdminFields", "bookings.moveStage", "notes.add", "notes.markBookingNotesRead", "payments.createLink", "payments.cancelLink", "payments.manualMarkPaid"]) {
      expect(transport.calls[path], `mounted original mutation: ${path}`).toBeTruthy();
      expect(transport.calls[path]).not.toHaveBeenCalled();
    }
    noActions();
  });

  it("preserves the original pending Save Details disable gate without duplicating updates or losing the reference draft", async () => {
    let resolveSave!: (value: object) => void;
    const pendingSave = new Promise<object>(resolve => { resolveSave = resolve; });
    transport.calls["bookings.updateAdminFields"] = vi.fn(() => pendingSave);
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    await openFromHeader("Edit references");
    const pts = referenceInput("booking-edit-pts-ref", "PTS Ref");
    await inputValue(pts, "PTS-pending");
    const save = button("Save Details", editor);
    expect(save.disabled).toBe(false);
    await click("Save Details", editor);
    expect(save.disabled).toBe(true);
    await click("Save Details", editor);
    await act(async () => editor.querySelector("summary")!.click());
    await openFromHeader("Edit references");
    expect(save.disabled).toBe(true);
    expect(pts.value).toBe("PTS-pending");
    onlyDetailsSave();
    await act(async () => { resolveSave({}); await pendingSave; });
    expect(save.disabled).toBe(false);
    expect(pts.value).toBe("PTS-pending");
    onlyDetailsSave();
  });

  it("retains the reference draft and original error feedback after a failed details save and retries the same payload", async () => {
    const errorToast = vi.spyOn(toast, "error");
    transport.calls["bookings.updateAdminFields"] = vi.fn(async () => ({})).mockRejectedValueOnce(new Error("PTS reference already exists"));
    await mount();
    const editor = container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
    await openFromHeader("Edit references");
    const pts = referenceInput("booking-edit-pts-ref", "PTS Ref");
    const orbit = referenceInput("booking-edit-orbit-ref", "Orbit Ref");
    await inputValue(pts, "PTS-retry");
    await inputValue(orbit, "ORB-retry");
    await click("Save Details", editor);
    expect(errorToast).toHaveBeenCalledWith("PTS reference already exists");
    expect(button("Save Details", editor).disabled).toBe(false);
    expect(editor.open).toBe(true);
    expect(pts.value).toBe("PTS-retry");
    expect(orbit.value).toBe("ORB-retry");
    onlyDetailsSave();
    await act(async () => editor.querySelector("summary")!.click());
    await openFromHeader("Edit references");
    await click("Save Details", editor);
    const update = transport.calls["bookings.updateAdminFields"];
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
    expect(button("Save Details", editor).disabled).toBe(false);
    expect(pts.value).toBe("PTS-retry");
    for (const [path, call] of Object.entries(transport.calls)) {
      if (path !== "bookings.updateAdminFields") expect(call, `unexpected mutation: ${path}`).not.toHaveBeenCalled();
    }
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
    expect(header.querySelector('a[href="#booking-edit-details"]')).toBeNull();
    expect(header.querySelector('a[href="#booking-edit-references"]')).toBeNull();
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
