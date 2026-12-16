// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route } from "wouter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

// Reuses the reference-layout suite's real page/Route/auth/UI harness. Only the
// tRPC transport is replaced; deferred responses and hook callbacks are real.
const transport = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  reads: vi.fn(),
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  invalidations: vi.fn(),
  events: [] as Array<{ path: string; input: any }>,
  network: vi.fn(() => { throw new Error("Network is forbidden in booking status-flow tests"); }),
}));

vi.mock("@/lib/trpc", async () => {
  const { useRef, useState } = await import("react");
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
      if (property === "useMutation") return (options?: any) => {
        const latest = useRef(options);
        latest.current = options;
        const [isPending, setPending] = useState(false);
        transport.calls[path] ??= vi.fn(async () => ({}));
        const invoke = async (input: any, callbacks?: any) => {
          setPending(true);
          transport.events.push({ path, input });
          let context: any;
          let result: any;
          let error: any;
          try {
            context = await latest.current?.onMutate?.(input);
            result = await transport.calls[path](input);
            await latest.current?.onSuccess?.(result, input, context);
            await callbacks?.onSuccess?.(result, input, context);
            return result;
          } catch (caught) {
            error = caught;
            await latest.current?.onError?.(caught, input, context);
            await callbacks?.onError?.(caught, input, context);
            throw caught;
          } finally {
            await latest.current?.onSettled?.(result, error, input, context);
            await callbacks?.onSettled?.(result, error, input, context);
            setPending(false);
          }
        };
        return {
          mutate: (input: any, callbacks?: any) => { void invoke(input, callbacks).catch(() => undefined); },
          mutateAsync: invoke,
          isPending,
          error: null,
        };
      };
      if (property === "invalidate") return async (input?: any) => {
        transport.invalidations(path, input);
      };
      if (["cancel", "setData"].includes(property)) return vi.fn(async () => undefined);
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
  currentStage: "New Booking", destination: "Spain", passengers: 2, numberOfNights: 7,
  departureDate: "2027-06-20", bookedDate: "2026-12-01", finalSupplierPaymentDate: "2027-05-01",
  ptsRef: "PTS-71", topdogRef: "TD-71", crmRef: "ORB-71", grossCost: "2400.00", expectedCommission: "120.00",
  reimbursementsRequired: false, orbitMarginPct: null, reducedMarginApproved: false, fnfVoucherUsed: false,
});
const stages = [
  "New Booking", "Creating own PTS file", "Incomplete Booking", "Query", "Reimb Docs Missing", "Urgent/Reimb", "T/O Package", "DP",
  "Added to PTS", "Commission Ready for Review", "Commission Claimable", "Commission Claimed", "Commission Due for Payment", "Commission Paid",
  "Cancelled", "Holding Accounts",
];
const systemStages = ["Commission Ready for Review", "Commission Claimable", "Commission Claimed", "Commission Due for Payment", "Commission Paid"];
const savedAndMoved = "Details saved and booking moved.";

beforeEach(() => {
  vi.clearAllMocks();
  transport.calls = {};
  transport.events = [];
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
async function inputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));
  expect(input.value).toBe(value);
}
function editor() {
  expect(container.querySelectorAll("#booking-edit-details")).toHaveLength(1);
  return container.querySelector<HTMLDetailsElement>("#booking-edit-details")!;
}
function ptsInput() { return editor().querySelector<HTMLInputElement>("#booking-edit-pts-ref")!; }
function paymentInput() {
  const label = Array.from(editor().querySelectorAll("label")).find(node => node.textContent?.includes("Final Supplier Payment Date"))!;
  expect(label).toBeTruthy();
  return label.parentElement!.querySelector<HTMLInputElement>('input[type="date"]')!;
}
async function openEditor() {
  const anchor = container.querySelector<HTMLAnchorElement>('.admin-booking-compact-header a[href="#booking-edit-references"]')!;
  expect(anchor).toBeTruthy();
  await act(async () => {
    anchor.click();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  expect(editor().open).toBe(true);
}
function selector() {
  expect(container.querySelectorAll('[aria-label="Booking stage"]')).toHaveLength(1);
  return container.querySelector<HTMLButtonElement>('[aria-label="Booking stage"]')!;
}
async function openSelector() {
  await act(async () => selector().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(document.body.querySelectorAll('[role="listbox"]')).toHaveLength(1);
}
async function closeSelector() {
  const listbox = document.body.querySelector<HTMLElement>('[role="listbox"]')!;
  await act(async () => listbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.body.querySelectorAll('[role="listbox"]')).toHaveLength(0);
}
async function choose(stage: string) {
  if (!document.body.querySelector('[role="listbox"]')) await openSelector();
  const option = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === stage)!;
  expect(option, `stage option: ${stage}`).toBeTruthy();
  await act(async () => option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}
function guard() {
  expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain('Required Details to Move to "Added to PTS"');
  return dialog;
}
function guardPts() { return guard().querySelector<HTMLInputElement>('input[placeholder="e.g. 2T0096300"]')!; }
function guardDate() { return guard().querySelector<HTMLInputElement>('input[type="date"]')!; }
function noActions() {
  expect(transport.events).toEqual([]);
  expect(Object.values(transport.calls).every(call => call.mock.calls.length === 0)).toBe(true);
}
function onlyWrites(paths: string[]) {
  expect(transport.events.map(event => event.path)).toEqual(paths);
  for (const [path, call] of Object.entries(transport.calls)) {
    if (!paths.includes(path)) expect(call, `unexpected mutation: ${path}`).not.toHaveBeenCalled();
  }
}
function assertMoveRefresh() {
  expect(transport.invalidations).toHaveBeenCalledWith("bookings.byId", { id: 71 });
  expect(transport.invalidations).toHaveBeenCalledWith("bookings.pipelineHistory", { bookingId: 71 });
  expect(transport.invalidations).toHaveBeenCalledWith("bookings.all", undefined);
}
function deferred<T = object>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function unsavedRequiredDrafts() {
  transport.data["bookings.byId"] = { ...booking(), ptsRef: null, finalSupplierPaymentDate: null };
  await mount();
  await openEditor();
  await inputValue(ptsInput(), " PTS-DRAFT-71 ");
  await inputValue(paymentInput(), "2027-05-09");
  await inputValue(editor().querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!, "Unsaved Customer");
  await inputValue(editor().querySelector<HTMLInputElement>("#booking-edit-orbit-ref")!, "ORB-unsaved");
  await choose("Added to PTS");
  expect(guardPts().value).toBe(" PTS-DRAFT-71 ");
  expect(guardDate().value).toBe("2027-05-09");
  expect(button("Save & Move", guard()).disabled).toBe(false);
  noActions();
}
const minimalSave = () => ({ bookingId: 71, ptsRef: "PTS-DRAFT-71", finalSupplierPaymentDate: new Date("2027-05-09") });

describe("Admin booking status flow — real mounted page, transport only", () => {
  it.each(["admin", "super_admin"])("provides %s one visible header stage selector, every original option, and no write on opening", async (role) => {
    transport.data["auth.me"] = { ...transport.data["auth.me"], role };
    await mount();
    const section = container.querySelector("section#booking-status[aria-label='Booking status controls']")!;
    expect(section).toBeTruthy();
    expect(section.closest(".admin-booking-compact-header")).toBeTruthy();
    expect(section.contains(selector())).toBe(true);
    expect(selector().closest('[hidden], [aria-hidden="true"], details:not([open])')).toBeNull();
    expect(selector().disabled).toBe(false);
    expect(container.querySelector('aside[aria-label="Booking controls and financial context"] [aria-label="Booking stage"]')).toBeNull();
    expect(button("Change status", editor())).toBeTruthy();
    expect(editor().querySelectorAll("input")).toHaveLength(12);
    await openSelector();
    const options = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.map(node => node.textContent)).toEqual(stages.map(stage => systemStages.includes(stage) ? `${stage} — managed in Commission Due` : stage));
    for (const stage of systemStages) {
      const option = options.find(node => node.textContent === `${stage} — managed in Commission Due`)!;
      expect(option.getAttribute("aria-disabled"), stage).toBe("true");
      await act(async () => option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
      noActions();
    }
    noActions();
  });

  it.each(["Creating own PTS file", "Incomplete Booking", "Reimb Docs Missing", "Urgent/Reimb", "T/O Package", "DP", "Added to PTS", "Cancelled", "Holding Accounts"])("moves allowed stage %s with exactly the original payload and refreshes booking, column and history", async (stage) => {
    await mount();
    await choose(stage);
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: stage }]]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    onlyWrites(["bookings.moveStage"]);
    assertMoveRefresh();
  });

  it("also retains New Booking as an allowed manual destination", async () => {
    transport.data["bookings.byId"] = { ...booking(), currentStage: "Creating own PTS file" };
    await mount();
    await choose("New Booking");
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "New Booking" }]]);
    onlyWrites(["bookings.moveStage"]);
    assertMoveRefresh();
  });

  it("saves an original PTS edit through Save Details, then manually changes stage without a second fields save", async () => {
    const success = vi.spyOn(toast, "success");
    transport.data["bookings.byId"] = { ...booking(), ptsRef: null };
    transport.calls["bookings.updateAdminFields"] = vi.fn(async (input) => {
      transport.data["bookings.byId"] = { ...transport.data["bookings.byId"], ...input };
      return {};
    });
    await mount();
    await openEditor();
    await inputValue(ptsInput(), "PTS-NEW-71");
    noActions();
    await click("Save Details", editor());
    expect(transport.calls["bookings.updateAdminFields"].mock.calls).toEqual([[{
      bookingId: 71, ptsRef: "PTS-NEW-71", topdogRef: "TD-71", crmRef: "ORB-71", destination: "Spain",
      finalSupplierPaymentDate: new Date("2027-05-01"), expectedCommission: 120, grossCost: 2400,
      passengers: 2, numberOfNights: 7, clientName: "Test Traveller", clientEmail: "traveller@example.test",
      departureDate: new Date("2027-06-20"), bookedDate: new Date("2026-12-01"),
    }]]);
    expect(success).toHaveBeenCalledWith("Details saved");
    await click("Change status", editor());
    await choose("Added to PTS");
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "Added to PTS" }]]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    assertMoveRefresh();
  });

  it("uses SAVED PTS/date for the old guard, keeps prefilled edit drafts, and explicitly saves only missing required fields before the move", async () => {
    const success = vi.spyOn(toast, "success");
    await unsavedRequiredDrafts();
    expect(transport.data["bookings.byId"].ptsRef).toBeNull();
    expect(transport.data["bookings.byId"].finalSupplierPaymentDate).toBeNull();
    expect(success).not.toHaveBeenCalled();
    await click("Save & Move", guard());
    expect(transport.events).toEqual([
      { path: "bookings.updateAdminFields", input: minimalSave() },
      { path: "bookings.moveStage", input: { bookingId: 71, toStage: "Added to PTS" } },
    ]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(success).toHaveBeenCalledWith(savedAndMoved);
    expect(ptsInput().value).toBe(" PTS-DRAFT-71 ");
    expect(paymentInput().value).toBe("2027-05-09");
    expect(editor().querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!.value).toBe("Unsaved Customer");
    expect(editor().querySelector<HTMLInputElement>("#booking-edit-orbit-ref")!.value).toBe("ORB-unsaved");
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    assertMoveRefresh();
  });

  it.each([
    ["reference only", null, "2027-05-01", { bookingId: 71, ptsRef: "PTS-DRAFT-71" }],
    ["date only", "PTS-71", null, { bookingId: 71, finalSupplierPaymentDate: new Date("2027-05-09") }],
  ])("guards an unsaved %s independently and excludes already-saved required fields from the minimal save", async (_label, ptsRef, finalSupplierPaymentDate, payload) => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef, finalSupplierPaymentDate };
    await mount();
    await openEditor();
    await inputValue(ptsInput(), "PTS-DRAFT-71");
    await inputValue(paymentInput(), "2027-05-09");
    await choose("Added to PTS");
    const dialog = guard();
    expect(dialog.querySelector('input[placeholder="e.g. 2T0096300"]') !== null).toBe(ptsRef === null);
    expect(dialog.querySelector('input[type="date"]') !== null).toBe(finalSupplierPaymentDate === null);
    noActions();
    await click("Save & Move", dialog);
    expect(transport.calls["bookings.updateAdminFields"].mock.calls).toEqual([[payload]]);
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "Added to PTS" }]]);
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
  });

  it.each([
    ["both missing", "", ""],
    ["whitespace PTS", "   ", "2027-05-09"],
    ["missing date", "PTS-DRAFT-71", ""],
  ])("keeps Save & Move disabled with %s and prevents either write", async (_label, ptsRef, date) => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef: null, finalSupplierPaymentDate: null };
    await mount();
    await choose("Added to PTS");
    await inputValue(guardPts(), ptsRef);
    await inputValue(guardDate(), date);
    expect(button("Save & Move", guard()).disabled).toBe(true);
    await click("Save & Move", guard());
    noActions();
    expect(guardPts().value).toBe(ptsRef);
    expect(guardDate().value).toBe(date);
  });

  it("retains the old payment-date-only guard for Holding Accounts and does not require or save a PTS ref", async () => {
    transport.data["bookings.byId"] = { ...booking(), ptsRef: null, finalSupplierPaymentDate: null };
    await mount();
    await choose("Holding Accounts");
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Required Details to Move to "Holding Accounts"');
    expect(dialog.querySelector('input[placeholder="e.g. 2T0096300"]')).toBeNull();
    expect(button("Save & Move", dialog).disabled).toBe(true);
    await inputValue(dialog.querySelector<HTMLInputElement>('input[type="date"]')!, "2027-05-09");
    noActions();
    await click("Save & Move", dialog);
    expect(transport.calls["bookings.updateAdminFields"].mock.calls).toEqual([[{ bookingId: 71, finalSupplierPaymentDate: new Date("2027-05-09") }]]);
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "Holding Accounts" }]]);
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
  });

  it("keeps saved required data authoritative when unrelated or required editor fields have unsaved changes", async () => {
    await mount();
    await openEditor();
    await inputValue(ptsInput(), "");
    await inputValue(paymentInput(), "");
    await inputValue(editor().querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!, "Unsaved Customer");
    await choose("Added to PTS");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    onlyWrites(["bookings.moveStage"]);
    expect(ptsInput().value).toBe("");
    expect(paymentInput().value).toBe("");
  });

  it.each(["PTS reference already exists", "Unable to save details"])("retains guard/context/drafts and prevents a move on save failure: %s", async (message) => {
    const error = vi.spyOn(toast, "error");
    const success = vi.spyOn(toast, "success");
    transport.calls["bookings.updateAdminFields"] = vi.fn().mockRejectedValue(new Error(message));
    await unsavedRequiredDrafts();
    await click("Save & Move", guard());
    expect(error).toHaveBeenCalledWith(message);
    expect(success).not.toHaveBeenCalledWith(savedAndMoved);
    expect(guardPts().value).toBe(" PTS-DRAFT-71 ");
    expect(guardDate().value).toBe("2027-05-09");
    expect(button("Save & Move", guard()).disabled).toBe(false);
    expect(selector().disabled).toBe(false);
    expect(transport.calls["bookings.updateAdminFields"].mock.calls).toEqual([[minimalSave()]]);
    onlyWrites(["bookings.updateAdminFields"]);
    expect(transport.invalidations).not.toHaveBeenCalledWith("bookings.pipelineHistory", { bookingId: 71 });
  });

  it("awaits both saves and deferred moves, does not close/succeed early, and prevents duplicate Save & Move", async () => {
    const save = deferred();
    const move = deferred();
    const success = vi.spyOn(toast, "success");
    transport.calls["bookings.updateAdminFields"] = vi.fn(() => save.promise);
    transport.calls["bookings.moveStage"] = vi.fn(() => move.promise);
    await unsavedRequiredDrafts();
    await click("Save & Move", guard());
    expect(selector().disabled).toBe(true);
    expect(button("Save & Move", guard()).disabled).toBe(true);
    await click("Save & Move", guard());
    expect(button("Cancel", guard()).disabled).toBe(true);
    await click("Cancel", guard());
    await act(async () => guard().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(guardPts().value).toBe(" PTS-DRAFT-71 ");
    onlyWrites(["bookings.updateAdminFields"]);
    expect(success).not.toHaveBeenCalledWith(savedAndMoved);
    await act(async () => { save.resolve({}); await save.promise; });
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    expect(button("Save & Move", guard()).disabled).toBe(true);
    expect(selector().disabled).toBe(true);
    expect(guardPts().value).toBe(" PTS-DRAFT-71 ");
    expect(guardDate().value).toBe("2027-05-09");
    expect(success).not.toHaveBeenCalledWith(savedAndMoved);
    expect(transport.invalidations).not.toHaveBeenCalledWith("bookings.pipelineHistory", { bookingId: 71 });
    await click("Save & Move", guard());
    expect(button("Cancel", guard()).disabled).toBe(true);
    await click("Cancel", guard());
    expect(guardDate().value).toBe("2027-05-09");
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    await act(async () => { move.resolve({}); await move.promise; });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(selector().disabled).toBe(false);
    expect(success.mock.calls.filter(([text]) => text === savedAndMoved)).toHaveLength(1);
    assertMoveRefresh();
  });

  it("retains required drafts, target stage and error context after move rejection and permits an explicit retry", async () => {
    const move = deferred();
    const error = vi.spyOn(toast, "error");
    const success = vi.spyOn(toast, "success");
    transport.calls["bookings.moveStage"] = vi.fn(() => move.promise);
    await unsavedRequiredDrafts();
    await click("Save & Move", guard());
    expect(button("Save & Move", guard()).disabled).toBe(true);
    expect(success).not.toHaveBeenCalledWith(savedAndMoved);
    await act(async () => { move.reject(new Error("Booking stage conflict; refresh and retry")); await move.promise.catch(() => undefined); });
    expect(error).toHaveBeenCalledWith("Booking stage conflict; refresh and retry");
    expect(success).not.toHaveBeenCalledWith(savedAndMoved);
    expect(guardPts().value).toBe(" PTS-DRAFT-71 ");
    expect(guardDate().value).toBe("2027-05-09");
    expect(button("Save & Move", guard()).disabled).toBe(false);
    expect(selector().disabled).toBe(false);
    expect(editor().querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!.value).toBe("Unsaved Customer");
    expect(editor().querySelector<HTMLInputElement>("#booking-edit-orbit-ref")!.value).toBe("ORB-unsaved");
    expect(transport.invalidations).not.toHaveBeenCalledWith("bookings.pipelineHistory", { bookingId: 71 });
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    transport.calls["bookings.moveStage"].mockResolvedValue({});
    await click("Save & Move", guard());
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([
      [{ bookingId: 71, toStage: "Added to PTS" }], [{ bookingId: 71, toStage: "Added to PTS" }],
    ]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(success).toHaveBeenCalledWith(savedAndMoved);
  });

  it("disables the original header selector during an ordinary Save Details or manual move without discarding the draft", async () => {
    const save = deferred();
    const move = deferred();
    transport.calls["bookings.updateAdminFields"] = vi.fn(() => save.promise);
    transport.calls["bookings.moveStage"] = vi.fn(() => move.promise);
    await mount();
    await openEditor();
    await inputValue(ptsInput(), "PTS-pending");
    await click("Save Details", editor());
    expect(selector().disabled).toBe(true);
    expect(button("Save Details", editor()).disabled).toBe(true);
    await click("Save Details", editor());
    expect(transport.calls["bookings.updateAdminFields"]).toHaveBeenCalledTimes(1);
    await act(async () => { save.resolve({}); await save.promise; });
    expect(selector().disabled).toBe(false);
    await choose("Creating own PTS file");
    expect(selector().disabled).toBe(true);
    expect(ptsInput().value).toBe("PTS-pending");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => { move.resolve({}); await move.promise; });
    expect(selector().disabled).toBe(false);
    onlyWrites(["bookings.updateAdminFields", "bookings.moveStage"]);
    assertMoveRefresh();
  });

  it("keeps Query's original separate confirmation, template, cancellation and exact message payload", async () => {
    await mount();
    await choose("Query");
    let dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Send Query to Agent");
    expect(dialog.textContent).toContain("shared note visible to the agent");
    expect(dialog.textContent).toContain("query notification email");
    expect(dialog.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("Hi Test,\n\nWe have a query regarding your booking. Please review the details and respond at your earliest convenience.\n\nThank you,\nJLT Group");
    noActions();
    await click("Cancel", dialog);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    noActions();
    await choose("Query");
    dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await inputValue(dialog.querySelector<HTMLTextAreaElement>("textarea")!, "  Please confirm the supplier details.  ");
    noActions();
    await click("Send & Move to Query", dialog);
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "Query", queryMessage: "Please confirm the supplier details." }]]);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    onlyWrites(["bookings.moveStage"]);
    assertMoveRefresh();
  });

  it("preserves Query's existing blank-message payload instead of introducing a required-field rule", async () => {
    await mount();
    await choose("Query");
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    await inputValue(dialog.querySelector<HTMLTextAreaElement>("textarea")!, "   ");
    expect(button("Send & Move to Query", dialog).disabled).toBe(false);
    await click("Send & Move to Query", dialog);
    expect(transport.calls["bookings.moveStage"].mock.calls).toEqual([[{ bookingId: 71, toStage: "Query", queryMessage: undefined }]]);
    onlyWrites(["bookings.moveStage"]);
  });

  it("opens the SAME header selector from Change status without saving/resetting customer, reference or message drafts", async () => {
    await mount();
    await openEditor();
    const originalEditor = editor();
    const originalInputs = Array.from(editor().querySelectorAll("input"));
    const client = editor().querySelector<HTMLInputElement>('input[placeholder="Client full name"]')!;
    const shared = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="Shared message (agent can see this)..."]')!;
    await inputValue(ptsInput(), "PTS-unsaved");
    await inputValue(client, "Unsaved Customer");
    await inputValue(shared, "Unsent message");
    await openSelector();
    noActions();
    await closeSelector();
    await click("Change status", editor());
    expect(document.body.querySelectorAll('[role="listbox"]')).toHaveLength(1);
    expect(selector().getAttribute("aria-expanded")).toBe("true");
    noActions();
    await closeSelector();
    expect(editor()).toBe(originalEditor);
    expect(Array.from(editor().querySelectorAll("input"))).toEqual(originalInputs);
    expect(ptsInput().value).toBe("PTS-unsaved");
    expect(client.value).toBe("Unsaved Customer");
    expect(shared.value).toBe("Unsent message");
    expect(editor().open).toBe(true);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    noActions();
  });

  it("does not add new admin-only Change status or header edit controls for a nonadmin", async () => {
    transport.data["auth.me"] = { id: 18, role: "staff", name: "Example Staff" };
    await mount();
    const header = container.querySelector(".admin-booking-compact-header")!;
    expect(header.querySelector('a[href="#booking-edit-details"]')).toBeNull();
    expect(header.querySelector('a[href="#booking-edit-references"]')).toBeNull();
    expect(Array.from(container.querySelectorAll("button")).filter(node => node.textContent?.trim() === "Change status")).toHaveLength(0);
    for (const text of ["Change agent", "More actions", "Merge", "Delete"]) expect(header.textContent).not.toContain(text);
    expect(container.querySelector('[aria-label="Stage and administrative actions"]')!.textContent).not.toContain("Record Historic Commission Paid");
    expect(button("Create Task", header)).toBeTruthy();
    noActions();
  });
});
