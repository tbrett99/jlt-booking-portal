// @vitest-environment happy-dom
/**
 * Actual AmendmentForm, React Query, tRPC hooks, UI controls and memory routing.
 * Only the external tRPC link returns synthetic records; no server is imported
 * at runtime, and fetch/XHR/HTTP/socket traffic is forbidden.
 */
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { TRPCClientError } from "@trpc/client";
import { Route, Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { toast } from "sonner";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trpc } from "@/lib/trpc";
import AmendmentForm from "./AmendmentForm";

type SupplierType = "add_supplier" | "remove_supplier" | "change_cost";
type ItemType = SupplierType | "other";
type SubmittedItem = {
  type: ItemType;
  supplierName: string | null;
  cost: null;
  oldCost: null;
  notes: string | null;
};
type Submission = {
  bookingId: number;
  details: string;
  lineItems: SubmittedItem[];
};
type Call = { path: string; type: string; input: unknown };
const BOOKING_ID = 7101;
const FORM_PATH = `/bookings/${BOOKING_ID}/amend`;
const SUBMIT_PATH = "amendments.submit";
const labels: Record<ItemType, string> = {
  add_supplier: "Add Supplier",
  remove_supplier: "Remove Supplier",
  change_cost: "Change Cost",
  other: "Other",
};
const DEFAULT_NET_AMOUNT = "1234.56";
const NET_AMOUNT_LABEL = "New NET amount due to supplier (excluding payments already made)";
const REQUIRED_NET_AMOUNT_ERROR = "Please enter the new NET amount due to the supplier for all 'Change Cost' items";
const INVALID_NET_AMOUNT_ERROR = "Please enter a valid non-negative NET amount with up to two decimal places (maximum £99,999,999.99)";
const supplierTypes: SupplierType[] = [
  "add_supplier",
  "remove_supplier",
  "change_cost",
];
const fixture = {
  id: BOOKING_ID,
  agentId: 9001,
  clientName: "Synthetic Traveller",
  currentStage: "Added to PTS",
  ptsRef: "SYNTHETIC-PTS-7101",
};
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let client: ReturnType<typeof trpc.createClient>;
let location: ReturnType<typeof memoryLocation> & { history: string[] };
let calls: Call[];
let unexpected: string[];
let submitResponse: unknown | Promise<unknown>;
let forbiddenNetwork: ReturnType<typeof vi.fn>;
let toastStart: number;

function writes() {
  return calls.filter(call => call.type === "mutation");
}
function submitted(index = 0): Submission {
  expect(writes()[index]?.path).toBe(SUBMIT_PATH);
  return writes()[index]!.input as Submission;
}
function notifications() {
  return toast.getHistory().slice(toastStart).flatMap(item =>
    "title" in item ? [{ type: item.type, title: item.title }] : []
  );
}
function expectError(message: string | RegExp) {
  expect(notifications().at(-1)).toEqual({
    type: "error",
    title: typeof message === "string" ? message : expect.stringMatching(message),
  });
  expect(writes()).toEqual([]);
  expect(location.history).toEqual([FORM_PATH]);
}
function button(text: string): HTMLButtonElement {
  const matches = [...container.querySelectorAll<HTMLButtonElement>("button")]
    .filter(item => item.textContent?.trim() === text);
  expect(matches, `one actual ${text} button`).toHaveLength(1);
  return matches[0]!;
}
function controls(label: RegExp): Array<HTMLInputElement | HTMLTextAreaElement> {
  return [...container.querySelectorAll<HTMLLabelElement>("label")]
    .filter(item => label.test(item.textContent?.trim() ?? ""))
    .map(item => {
      expect(item.htmlFor, "supplier labels must target real controls").not.toBe("");
      const control = document.getElementById(item.htmlFor);
      expect(control && container.contains(control)).toBe(true);
      expect(control?.matches("input,textarea")).toBe(true);
      return control as HTMLInputElement | HTMLTextAreaElement;
    });
}
function supplierName(index = 0) {
  const control = controls(/^Supplier Name\b/)[index];
  expect(control, `supplier name for row ${index + 1}`).toBeDefined();
  return control!;
}
function supplierReference(index = 0) {
  const control = controls(/^Supplier Reference\b/)[index];
  expect(control, `supplier reference for row ${index + 1}`).toBeDefined();
  return control!;
}
function newNetAmount(index = 0) {
  const control = controls(/^New NET amount due \(£\)/)[index];
  expect(control, `new NET amount for Change Cost row ${index + 1}`).toBeDefined();
  expect(control).toBeInstanceOf(HTMLInputElement);
  return control as HTMLInputElement;
}
function supplierNotes(index = 0) {
  const control = controls(/^(Notes \(optional\)|Change required)/)[index];
  expect(control, `supplier notes for row ${index + 1}`).toBeDefined();
  return control!;
}
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
async function mount() {
  await act(async () => {
    root.render(React.createElement(
      trpc.Provider,
      { client, queryClient } as any,
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          Router,
          { hook: location.hook, searchHook: location.searchHook },
          React.createElement(Route, {
            path: "/bookings/:id/amend",
            component: AmendmentForm,
          })
        )
      )
    ));
  });
  await settle();
}
async function click(control: HTMLButtonElement) {
  await act(async () => { control.click(); });
  await settle();
}
async function dispatchSubmit() {
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
  });
  await settle();
}
async function choose(type: ItemType) {
  const matches = [...container.querySelectorAll<HTMLButtonElement>("button")]
    .filter(item => item.textContent?.trim().startsWith(labels[type]));
  expect(matches, `one ${labels[type]} type choice`).toHaveLength(1);
  await click(matches[0]!);
}
async function edit(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(control.value).toBe(value);
}
async function fillRow(index: number, name: string, reference: string, notes = "", amount = DEFAULT_NET_AMOUNT) {
  await edit(supplierName(index), name);
  await edit(supplierReference(index), reference);
  await edit(supplierNotes(index), notes);
  // Supplier rows share a field group; only Change Cost has a NET control.
  // A valid amount keeps all existing reference/name/notes cases focused.
  const fields = supplierReference(index).parentElement!.parentElement!;
  const amountControl = controls(/^New NET amount due \(£\)/)
    .find(control => fields.contains(control));
  if (amountControl) await edit(amountControl, amount);
}
async function chooseAllSuppliers() {
  for (const type of supplierTypes) await choose(type);
  for (let index = 0; index < supplierTypes.length; index++) {
    await fillRow(index, `Synthetic Supplier ${index + 1}`, `000${index + 1}/A-B`,
      index === 2 ? "Change the room category, retaining the same travel dates." : "");
  }
}
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  forbiddenNetwork = vi.fn(() => {
    throw new Error("Network forbidden in synthetic amendment form tests");
  });
  vi.stubGlobal("fetch", forbiddenNetwork);
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(forbiddenNetwork);
  vi.spyOn(http, "request").mockImplementation(forbiddenNetwork);
  vi.spyOn(http, "get").mockImplementation(forbiddenNetwork);
  vi.spyOn(https, "request").mockImplementation(forbiddenNetwork);
  vi.spyOn(https, "get").mockImplementation(forbiddenNetwork);
  vi.spyOn(net, "connect").mockImplementation(forbiddenNetwork);
  vi.spyOn(net, "createConnection").mockImplementation(forbiddenNetwork);
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(forbiddenNetwork);
  calls = [];
  unexpected = [];
  submitResponse = { success: true };
  toastStart = toast.getHistory().length;
  location = memoryLocation({ path: FORM_PATH, record: true });
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client = trpc.createClient({
    links: [() => ({ op }) => observable(observer => {
      calls.push({ path: op.path, type: op.type, input: op.input });
      let response: unknown;
      if (op.path === "bookings.byId" && op.type === "query") response = fixture;
      else if (op.path === SUBMIT_PATH && op.type === "mutation") response = submitResponse;
      else {
        unexpected.push(`${op.type}:${op.path}`);
        response = Promise.reject(new Error(`Unexpected transport path: ${op.path}`));
      }
      Promise.resolve(response).then(value => {
        observer.next({ result: { data: value } });
        observer.complete();
      }, error => observer.error(new TRPCClientError(error.message)));
      return () => {};
    })],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  queryClient.clear();
  container.remove();
  toast.dismiss();
  try {
    expect(forbiddenNetwork).not.toHaveBeenCalled();
    expect(unexpected).toEqual([]);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("mounted amendment supplier references (synthetic transport only)", () => {
  it("opens one form with labelled references and a Change Cost-only remaining NET amount without writes", async () => {
    await mount();
    expect(container.textContent).toContain("Synthetic Traveller");
    expect(container.querySelectorAll("form")).toHaveLength(1);
    expect(calls).toEqual([{ path: "bookings.byId", type: "query", input: { id: BOOKING_ID } }]);
    expect(writes()).toEqual([]);
    await choose("add_supplier");
    await choose("remove_supplier");
    expect(controls(/^New NET amount due \(£\)/)).toEqual([]);
    expect(container.querySelectorAll("input")).toHaveLength(4);
    expect(container.textContent).not.toMatch(/\bNET\b|old (?:cost|price)|new (?:cost|price)|mandatory.{0,30}price/i);
    await choose("change_cost");
    for (let index = 0; index < supplierTypes.length; index++) {
      await fillRow(index, `Synthetic Supplier ${index + 1}`, `000${index + 1}/A-B`,
        index === 2 ? "Change the room category, retaining the same travel dates." : "");
    }
    expect(controls(/^Supplier Name\b/)).toHaveLength(3);
    expect(controls(/^Supplier Reference\b/)).toHaveLength(3);
    for (const control of controls(/^Supplier Reference\b/)) {
      expect(control).toBeInstanceOf(HTMLInputElement);
      expect((control as HTMLInputElement).type).toBe("text");
      expect((control as HTMLInputElement).maxLength).toBe(100);
    }
    expect(controls(/^New NET amount due \(£\)/)).toHaveLength(1);
    const amount = newNetAmount();
    expect(amount.type).toBe("text");
    expect(amount.inputMode).toBe("decimal");
    expect(amount.maxLength).toBe(11);
    const helper = document.getElementById(amount.getAttribute("aria-describedby")!);
    expect(helper && container.contains(helper)).toBe(true);
    expect(helper?.textContent).toBe("Amount still to be paid to the supplier, excluding payments already made.");
    expect(supplierReference(2).parentElement!.parentElement!.contains(amount)).toBe(true);
    for (const index of [0, 1]) {
      expect(supplierReference(index).parentElement!.parentElement!.contains(amount)).toBe(false);
    }
    expect(container.querySelectorAll("input")).toHaveLength(7);
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/old (?:cost|price)|new (?:cost|price)|mandatory.{0,30}price/i);
    expect(container.textContent).toContain("Provide the new NET amount still to be paid to the supplier, excluding any payments already made.");
    expect(container.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect(container.querySelector("form")!.contains(button("Submit Amendment"))).toBe(true);
    expect(button("Submit Amendment").closest("form")).not.toBeNull();
    expect(writes()).toEqual([]);
    expect(location.history).toEqual([FORM_PATH]);
  });

  it.each([
    { type: "add_supplier" as const, reference: "00012-A/B.C:#7", notes: "" },
    { type: "remove_supplier" as const, reference: "00199/AB-7.02", notes: "  Retain the original passenger names.\nKeep the existing transfer.  " },
    { type: "change_cost" as const, reference: "00007:A-9/part.01", notes: "  Upgrade the room category; keep the same dates.  " },
  ])("submits $type with a trimmed punctuation/leading-zero reference and null financial fields", async ({ type, reference, notes }) => {
    await mount();
    await choose(type);
    await fillRow(0, "  Synthetic Supplier  ", `  ${reference}  `, notes);
    expect(writes()).toEqual([]);
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    const amount = type === "change_cost" ? `${NET_AMOUNT_LABEL}: £${DEFAULT_NET_AMOUNT}` : "";
    expect(submitted()).toEqual({
      bookingId: BOOKING_ID,
      details: `${labels[type]}: Synthetic Supplier — Supplier reference: ${reference}${amount ? ` — ${amount}` : ""}${notes.trim() ? ` (${notes.trim()})` : ""}`,
      lineItems: [{
        type, supplierName: "Synthetic Supplier", cost: null, oldCost: null,
        notes: `Supplier reference: ${reference}${amount ? `\n${amount}` : ""}${notes.trim() ? `\n${notes.trim()}` : ""}`,
      }],
    });
    expect(notifications().at(-1)).toEqual({ type: "success", title: "Amendment submitted successfully" });
    expect(location.history).toEqual([FORM_PATH, `/bookings/${BOOKING_ID}`]);
  });

  it("rejects a missing reference independently for Add Supplier, Remove Supplier and Change Cost", async () => {
    await mount();
    await chooseAllSuppliers();
    for (let index = 0; index < supplierTypes.length; index++) {
      await edit(supplierReference(index), "");
      await click(button("Submit Amendment"));
      expectError(/enter a supplier reference/i);
      expect(supplierName(index).value).toBe(`Synthetic Supplier ${index + 1}`);
      await edit(supplierReference(index), `000${index + 1}/A-B`);
    }
  });

  it("rejects whitespace-only references for each supplier type without discarding the draft", async () => {
    await mount();
    await chooseAllSuppliers();
    for (let index = 0; index < supplierTypes.length; index++) {
      await edit(supplierReference(index), "   \t  ");
      await click(button("Submit Amendment"));
      expectError(/enter a supplier reference/i);
      expect(supplierReference(index).value.trim()).toBe("");
      await edit(supplierReference(index), `000${index + 1}/A-B`);
    }
  });

  it("rejects overlong references for every supplier type and accepts the trimmed 100-character boundary", async () => {
    await mount();
    await chooseAllSuppliers();
    for (let index = 0; index < supplierTypes.length; index++) {
      // Native maxLength prevents submission; dispatching the real form event
      // also verifies the handler guard for programmatically supplied drafts.
      await edit(supplierReference(index), `  ${"0".repeat(101)}  `);
      await click(button("Submit Amendment"));
      expect(writes()).toEqual([]);
      await dispatchSubmit();
      expectError(/100 characters or fewer/i);
      await edit(supplierReference(index), `000${index + 1}/A-B`);
    }
    const boundary = `000/${"A".repeat(96)}`;
    expect(boundary).toHaveLength(100);
    for (let index = 0; index < supplierTypes.length; index++) {
      await edit(supplierReference(index), `  ${boundary}  `);
    }
    await dispatchSubmit();
    expect(writes()).toHaveLength(1);
    expect(submitted().lineItems).toHaveLength(3);
    for (const item of submitted().lineItems) {
      expect(item.cost).toBeNull();
      expect(item.oldCost).toBeNull();
      expect(item.notes).toMatch(new RegExp(`^Supplier reference: ${boundary}`));
    }
  });

  it("still requires a supplier name for each supplier type even with a valid reference", async () => {
    await mount();
    await chooseAllSuppliers();
    for (let index = 0; index < supplierTypes.length; index++) {
      await edit(supplierName(index), "   ");
      await click(button("Submit Amendment"));
      expectError(/enter a supplier name/i);
      expect(supplierReference(index).value).toBe(`000${index + 1}/A-B`);
      await edit(supplierName(index), `Synthetic Supplier ${index + 1}`);
    }
  });

  it("still requires Change Cost instructions alongside a valid new NET amount", async () => {
    await mount();
    await choose("change_cost");
    await fillRow(0, "Synthetic Supplier", "00077/CHANGE", "");
    for (const description of ["", "  \t  "]) {
      await edit(supplierNotes(), description);
      await click(button("Submit Amendment"));
      expectError(/describe the change/i);
    }
    await edit(supplierNotes(), "Use the newly agreed room category.");
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted().lineItems[0]).toEqual({
      type: "change_cost", supplierName: "Synthetic Supplier", cost: null, oldCost: null,
      notes: `Supplier reference: 00077/CHANGE\n${NET_AMOUNT_LABEL}: £${DEFAULT_NET_AMOUNT}\nUse the newly agreed room category.`,
    });
  });

  it.each(["", "   ", "  \t  "])("requires a non-empty trimmed Change Cost NET amount for draft %j", async amount => {
    await mount();
    await choose("change_cost");
    await fillRow(0, "Synthetic Supplier", "00077/NET", "Keep the original travel dates.", amount);
    await click(button("Submit Amendment"));
    expectError(REQUIRED_NET_AMOUNT_ERROR);
    expect(newNetAmount().value).toBe(amount);
    expect(supplierName().value).toBe("Synthetic Supplier");
    expect(supplierReference().value).toBe("00077/NET");
    expect(supplierNotes().value).toBe("Keep the original travel dates.");
    await edit(newNetAmount(), "87.25");
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted().lineItems[0]!.notes).toBe(`Supplier reference: 00077/NET\n${NET_AMOUNT_LABEL}: £87.25\nKeep the original travel dates.`);
  });

  it.each([
    "-1", "-0.01", "+1", "NaN", "Infinity", "-Infinity", "1e3", "1E+3",
    "1,234.56", "£12.34", ".50", "1.", "1.234", "12 34", "12.3.4",
    "100000000", "99999999.999", "000000000000",
  ])("rejects invalid or out-of-bound NET draft %j without silently coercing it", async amount => {
    await mount();
    await choose("change_cost");
    await fillRow(0, "Synthetic Supplier", "00077/NET", "Keep the original travel dates.", amount);
    // Dispatch the actual form event as well as clicking: native maxLength
    // must not hide the handler guard for programmatically supplied drafts.
    await click(button("Submit Amendment"));
    expect(writes()).toEqual([]);
    await dispatchSubmit();
    expectError(INVALID_NET_AMOUNT_ERROR);
    expect(newNetAmount().value).toBe(amount);
    expect(supplierReference().value).toBe("00077/NET");
    expect(supplierNotes().value).toBe("Keep the original travel dates.");
  });

  it.each([
    { draft: "0", amount: "0" },
    { draft: "0.00", amount: "0.00" },
    { draft: "7", amount: "7" },
    { draft: "12.3", amount: "12.3" },
    { draft: "  0042.50  ", amount: "0042.50" },
    { draft: "99999999", amount: "99999999" },
    { draft: "99999999.99", amount: "99999999.99" },
    { draft: "  99999999.99  ", amount: "99999999.99" },
  ])("accepts exact non-negative NET draft $draft as £$amount, including zero and the maximum", async ({ draft, amount }) => {
    await mount();
    await choose("change_cost");
    await fillRow(0, "  Synthetic Supplier  ", "  00077/NET  ", "  Use the agreed supplier terms.  ", draft);
    expect(writes()).toEqual([]);
    // Whitespace may exceed the input's native maxLength, but only the
    // trimmed amount is validated and persisted; never parse a float.
    await dispatchSubmit();
    expect(writes()).toHaveLength(1);
    expect(submitted()).toEqual({
      bookingId: BOOKING_ID,
      details: `Change Cost: Synthetic Supplier — Supplier reference: 00077/NET — ${NET_AMOUNT_LABEL}: £${amount} (Use the agreed supplier terms.)`,
      lineItems: [{
        type: "change_cost", supplierName: "Synthetic Supplier", cost: null, oldCost: null,
        notes: `Supplier reference: 00077/NET\n${NET_AMOUNT_LABEL}: £${amount}\nUse the agreed supplier terms.`,
      }],
    });
    expect(notifications().at(-1)).toEqual({ type: "success", title: "Amendment submitted successfully" });
    expect(location.history).toEqual([FORM_PATH, `/bookings/${BOOKING_ID}`]);
  });

  it("requires each Change Cost row's own amount and keeps amounts associated with their supplier references", async () => {
    await mount();
    await choose("add_supplier");
    await choose("remove_supplier");
    await choose("change_cost");
    await click(button("Add another change cost row"));
    await click(button("Add another change cost row"));
    await fillRow(0, "Synthetic Added Hotel", "000/ADD");
    await fillRow(1, "Synthetic Removed Transfer", "000/REMOVE");
    const rows = [
      { supplier: "Synthetic Flights", reference: "001/FLIGHT", amount: "0", notes: "No further supplier payment is due." },
      { supplier: "Synthetic Cruise", reference: "002/CRUISE", amount: "0042.50", notes: "Use the agreed cabin category." },
      { supplier: "Synthetic Hotel", reference: "003/HOTEL", amount: "99999999.99", notes: "Keep the confirmed supplier terms." },
    ];
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]!;
      await fillRow(index + 2, row.supplier, row.reference, row.notes, row.amount);
    }
    expect(controls(/^New NET amount due \(£\)/)).toHaveLength(3);
    expect(new Set(controls(/^New NET amount due \(£\)/).map(control => control.id)).size).toBe(3);
    for (let index = 0; index < rows.length; index++) {
      expect(supplierReference(index + 2).parentElement!.parentElement!.contains(newNetAmount(index))).toBe(true);
      await edit(newNetAmount(index), "   ");
      await click(button("Submit Amendment"));
      expectError(REQUIRED_NET_AMOUNT_ERROR);
      for (let other = 0; other < rows.length; other++) {
        expect(supplierReference(other + 2).value).toBe(rows[other]!.reference);
        expect(newNetAmount(other).value).toBe(other === index ? "   " : rows[other]!.amount);
      }
      await edit(newNetAmount(index), rows[index]!.amount);
    }
    await edit(newNetAmount(1), "42.501");
    await click(button("Submit Amendment"));
    expectError(INVALID_NET_AMOUNT_ERROR);
    expect(newNetAmount(0).value).toBe("0");
    expect(newNetAmount(2).value).toBe("99999999.99");
    await edit(newNetAmount(1), "0042.50");
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted()).toEqual({
      bookingId: BOOKING_ID,
      details: [
        "Add Supplier: Synthetic Added Hotel — Supplier reference: 000/ADD",
        "Remove Supplier: Synthetic Removed Transfer — Supplier reference: 000/REMOVE",
        ...rows.map(row => `Change Cost: ${row.supplier} — Supplier reference: ${row.reference} — ${NET_AMOUNT_LABEL}: £${row.amount} (${row.notes})`),
      ].join("\n"),
      lineItems: [
        { type: "add_supplier", supplierName: "Synthetic Added Hotel", cost: null, oldCost: null, notes: "Supplier reference: 000/ADD" },
        { type: "remove_supplier", supplierName: "Synthetic Removed Transfer", cost: null, oldCost: null, notes: "Supplier reference: 000/REMOVE" },
        ...rows.map(row => ({
          type: "change_cost", supplierName: row.supplier, cost: null, oldCost: null,
          notes: `Supplier reference: ${row.reference}\n${NET_AMOUNT_LABEL}: £${row.amount}\n${row.notes}`,
        })),
      ],
    });
  });

  it("keeps multiple rows independent and submits all selected changes through one existing mutation", async () => {
    await mount();
    await choose("add_supplier");
    await click(button("Add another add supplier row"));
    await choose("remove_supplier");
    await choose("change_cost");
    await fillRow(0, "Synthetic Hotel", "001/HOTEL", "First row notes.");
    await fillRow(1, "Synthetic Transfers", "", "Second row instructions.\nRetain both journeys.");
    await fillRow(2, "Synthetic Cruise", "002:CRUISE", "Removal only; leave the hotel.");
    await fillRow(3, "Synthetic Flights", "003.FLIGHT/A", "Change the cabin category.");
    await click(button("Submit Amendment"));
    expectError(/enter a supplier reference/i);
    expect(supplierReference(0).value).toBe("001/HOTEL");
    expect(supplierReference(2).value).toBe("002:CRUISE");
    expect(supplierReference(3).value).toBe("003.FLIGHT/A");
    await edit(supplierReference(1), "  000/TRANSFER-B  ");
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted().lineItems).toEqual([
      { type: "add_supplier", supplierName: "Synthetic Hotel", cost: null, oldCost: null, notes: "Supplier reference: 001/HOTEL\nFirst row notes." },
      { type: "add_supplier", supplierName: "Synthetic Transfers", cost: null, oldCost: null, notes: "Supplier reference: 000/TRANSFER-B\nSecond row instructions.\nRetain both journeys." },
      { type: "remove_supplier", supplierName: "Synthetic Cruise", cost: null, oldCost: null, notes: "Supplier reference: 002:CRUISE\nRemoval only; leave the hotel." },
      { type: "change_cost", supplierName: "Synthetic Flights", cost: null, oldCost: null, notes: `Supplier reference: 003.FLIGHT/A\n${NET_AMOUNT_LABEL}: £${DEFAULT_NET_AMOUNT}\nChange the cabin category.` },
    ]);
    const details = submitted().details;
    for (const value of ["Add Supplier", "Remove Supplier", "Change Cost", "Synthetic Hotel", "Synthetic Transfers", "Synthetic Cruise", "Synthetic Flights", "Supplier reference: 001/HOTEL", "Supplier reference: 000/TRANSFER-B", "Supplier reference: 002:CRUISE", "Supplier reference: 003.FLIGHT/A", `${NET_AMOUNT_LABEL}: £${DEFAULT_NET_AMOUNT}`, "Second row instructions.\nRetain both journeys."]) {
      expect(details).toContain(value);
    }
  });

  it("keeps Other description-only, requires its notes and preserves their content without a reference prefix", async () => {
    await mount();
    await choose("other");
    expect(container.querySelectorAll("input")).toHaveLength(0);
    expect(controls(/^Supplier Reference\b/)).toEqual([]);
    expect(controls(/^New NET amount due \(£\)/)).toEqual([]);
    const description = container.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(description).not.toBeNull();
    await edit(description, "   ");
    await click(button("Submit Amendment"));
    expectError(/describe the 'Other' amendment/i);
    const notes = "Correct the traveller's title.\nKeep spelling, punctuation & itinerary unchanged: 001/A.";
    await edit(description, `  ${notes}  `);
    expect(writes()).toEqual([]);
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted()).toEqual({
      bookingId: BOOKING_ID, details: `Other: ${notes}`,
      lineItems: [{ type: "other", supplierName: null, cost: null, oldCost: null, notes }],
    });
    expect(submitted().lineItems[0]!.notes).not.toContain("Supplier reference:");
  });

  it("disables pending duplicate submits and retains the complete failed draft for an explicit retry", async () => {
    const request = deferred();
    submitResponse = request.promise;
    await mount();
    await choose("change_cost");
    await fillRow(0, "  Synthetic Supplier  ", "  0009/RETRY-A  ", "  Change the room.\nKeep the travel dates.  ", "  0042.50  ");
    expect(writes()).toEqual([]);
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(1);
    expect(submitted()).toEqual({
      bookingId: BOOKING_ID,
      details: `Change Cost: Synthetic Supplier — Supplier reference: 0009/RETRY-A — ${NET_AMOUNT_LABEL}: £0042.50 (Change the room.\nKeep the travel dates.)`,
      lineItems: [{
        type: "change_cost", supplierName: "Synthetic Supplier", cost: null, oldCost: null,
        notes: `Supplier reference: 0009/RETRY-A\n${NET_AMOUNT_LABEL}: £0042.50\nChange the room.\nKeep the travel dates.`,
      }],
    });
    const pending = button("Submitting...");
    expect(pending.disabled).toBe(true);
    expect(newNetAmount().value).toBe("  0042.50  ");
    await click(pending);
    expect(writes()).toHaveLength(1);
    await act(async () => { request.reject(new Error("Synthetic amendment service unavailable")); });
    await settle();
    expect(notifications().at(-1)).toEqual({ type: "error", title: "Synthetic amendment service unavailable" });
    expect(button("Submit Amendment").disabled).toBe(false);
    expect(supplierName().value).toBe("  Synthetic Supplier  ");
    expect(supplierReference().value).toBe("  0009/RETRY-A  ");
    expect(newNetAmount().value).toBe("  0042.50  ");
    expect(supplierNotes().value).toBe("  Change the room.\nKeep the travel dates.  ");
    expect(location.history).toEqual([FORM_PATH]);
    await settle();
    expect(writes()).toHaveLength(1);
    submitResponse = { success: true };
    await click(button("Submit Amendment"));
    expect(writes()).toHaveLength(2);
    expect(submitted(1)).toEqual(submitted(0));
    expect(writes().map(call => call.path)).toEqual([SUBMIT_PATH, SUBMIT_PATH]);
    expect(location.history).toEqual([FORM_PATH, `/bookings/${BOOKING_ID}`]);
  });
});
