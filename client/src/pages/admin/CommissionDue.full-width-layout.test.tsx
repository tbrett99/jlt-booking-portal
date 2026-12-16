// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mount the actual page and UI; isolate external transport, identity and notifications.
const external = vi.hoisted(() => ({
  bookings: [] as any[],
  mutations: [] as Array<{ path: string; input: any }>,
  error: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: 1, role: "admin", isActive: true, mustChangePassword: false }, loading: false, error: null }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: external.error } }));
vi.mock("@/lib/trpc", () => {
  const nodes = new Map<string, any>();
  function node(path = ""): any {
    if (nodes.has(path)) return nodes.get(path);
    const proxy = new Proxy({}, { get: (_target, key: string) => {
      if (key === "useUtils") return () => node("utils");
      if (key === "useQuery") return () => ({ data: path === "commissionDue.list" ? external.bookings : undefined, isLoading: false });
      if (key === "useMutation") return () => ({ isPending: false, mutate: (input: any) => external.mutations.push({ path, input }) });
      if (key === "query") return async (input: any) => ({ actorId: 1, asOf: new Date().toISOString(), rows: (input?.bookingIds ?? []).map((bookingId: number) => ({ bookingId, revision: 0, sourceFingerprint: "a".repeat(64), displayStatus: "unchecked", record: null })) });
      if (["invalidate", "cancel", "setData"].includes(key)) return async () => undefined;
      if (key === "getData") return () => external.bookings;
      return node(path ? `${path}.${key}` : key);
    }});
    nodes.set(path, proxy);
    return proxy;
  }
  return { trpc: node() };
});
import CommissionDue from "./CommissionDue";

let root: Root;
let host: HTMLDivElement;
function booking(id: number, clientName: string, patch: Record<string, any> = {}) {
  return { id, clientName, agentName: "Synthetic agent", currentStage: "Commission Due", createdAt: "2026-01-01", departureDate: "2020-01-01", finalSupplierPaymentDate: "2026-01-01", ...patch };
}
function button(text: string, scope: ParentNode = host) {
  const found = Array.from(scope.querySelectorAll("button")).find(item => item.textContent?.trim() === text);
  expect(found, text).toBeTruthy();
  return found!;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function input(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).React = React;
  external.bookings = [booking(81, "Synthetic Alpha", { hasOutstandingRefund: true }), booking(82, "Synthetic Beta", { departureDate: "2099-01-01", finalSupplierPaymentDate: "2026-02-01" })];
  external.mutations.length = 0;
  external.error.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("Commission Due full-width layout", () => {
  it("places all guidance once above the queue without a rail and retains per-file controls", async () => {
    await act(async () => root.render(<CommissionDue />));
    const context = host.querySelector('section[aria-label="Commission review context"]')!;
    const queue = host.querySelector('section[aria-label="Commission review queue"]')!;
    expect(host.querySelectorAll('[aria-label="Commission review context"]')).toHaveLength(1);
    expect(host.querySelectorAll('[aria-label="Commission review queue"]')).toHaveLength(1);
    expect(host.querySelector("aside")).toBeNull();
    expect(host.querySelector(".portal-v2-rail")).toBeNull();
    expect(host.querySelector(".portal-commission-due-full-width")).toBeTruthy();
    expect(context.parentElement).toBe(queue.parentElement);
    expect(queue.parentElement!.classList.contains("portal-v2-workspace-single")).toBe(true);
    expect(queue.parentElement!.className).not.toContain("xl:grid-cols");
    expect(context.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(context.querySelector("h2")?.textContent).toBe("Review before progression");
    const guidance = [
      "A final supplier payment date makes a file ready for review, not automatic payment. Compare the financial snapshot with current PTS details.",
      "Prechecks are advice only. Outstanding refunds, amendments and reimbursements still require the existing individual confirmation.",
      "Use Minus for a top-up request or Move Date to defer review. In Contract holds remain next to each file’s progression action.",
    ];
    expect(Array.from(context.querySelectorAll("p")).map(item => item.textContent)).toEqual(guidance);
    for (const text of guidance) expect(host.textContent!.split(text)).toHaveLength(2);
    expect(context.querySelector(".md\\:grid-cols-3")).toBeTruthy();
    expect(queue.querySelector('a[href="/bookings/81"]')).toBeTruthy();
    expect(host.querySelector('a[href="/commission-forecast"]')).toBeTruthy();
    const row = queue.querySelector('.lg\\:grid-cols-\\[auto_minmax\\(0\\,1fr\\)_14rem\\]');
    expect(row).toBeTruthy();
    const actions = row!.querySelector(".portal-action-row")!;
    for (const text of ["Minus", "Move Date", "Mark Claimable"]) expect(button(text, actions)).toBeTruthy();
    expect(external.mutations).toEqual([]);
  });

  it("retains search, date and sort filters, selection, and the outstanding-items dialog guard", async () => {
    await act(async () => root.render(<CommissionDue />));
    const search = host.querySelector<HTMLInputElement>("#commission-due-search")!;
    await input(search, "Alpha");
    expect(host.querySelector('a[href="/bookings/81"]')).toBeTruthy();
    expect(host.querySelector('a[href="/bookings/82"]')).toBeNull();
    await input(search, "");
    await click(button("Past departure only"));
    expect(host.querySelector('a[href="/bookings/82"]')).toBeNull();
    await click(button("Past departure only"));
    const order = host.querySelector("select")!;
    await act(async () => { order.value = "newest"; order.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(Array.from(host.querySelectorAll('a[href^="/bookings/"]')).map(item => item.getAttribute("href"))).toEqual(["/bookings/82", "/bookings/81"]);
    await click(button("Select all 2 eligible"));
    expect(host.textContent).toContain("2 bookings selected");
    await click(button("Clear"));
    expect(host.textContent).not.toContain("2 bookings selected");
    const alphaRow = host.querySelector('a[href="/bookings/81"]')!.closest(".portal-panel")!;
    await click(button("Mark Claimable", alphaRow));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Outstanding items on this booking");
    await click(button("Confirm & Mark Claimable", dialog));
    expect(external.mutations).toEqual([]);
    expect(external.error).toHaveBeenCalledWith("Please confirm that you have reviewed the outstanding booking items before proceeding.");
    await click(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    await click(button("Confirm & Mark Claimable", dialog));
    expect(external.mutations).toEqual([{ path: "bookings.moveStage", input: { bookingId: 81, toStage: "Commission Claimable", vatAmount: null, confirmOutstandingActions: true } }]);
  });
});
