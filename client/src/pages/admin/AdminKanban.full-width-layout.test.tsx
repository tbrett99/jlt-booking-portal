// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ queries: [] as { path: string; input: unknown }[], mutations: [] as unknown[] }));
vi.mock("@/lib/trpc", () => {
  const rows = [
    { id: 701, clientName: "First Traveller", currentStage: "New Booking", createdAt: new Date("2026-12-01"), departureDate: new Date("2027-06-20"), finalSupplierPaymentDate: null },
    { id: 702, clientName: "Second Traveller", currentStage: "Query", createdAt: new Date("2026-12-02"), departureDate: new Date("2027-07-20"), finalSupplierPaymentDate: null },
  ];
  const node = (path = ""): any => new Proxy(() => undefined, {
    get: (_, key: string) => {
      if (key === "useUtils") return () => node();
      if (key === "invalidate") return vi.fn(async () => undefined);
      if (key === "useQuery") return (input: unknown) => {
        mock.queries.push({ path, input });
        return { data: path === "bookings.all" ? rows : path === "bookings.ptsExportPendingCount" ? { count: 0 } : [], isLoading: false };
      };
      if (key === "useMutation") return () => ({ isPending: false, mutate: (input: unknown) => mock.mutations.push({ path, input }), mutateAsync: async (input: unknown) => { mock.mutations.push({ path, input }); return {}; } });
      return node(path ? `${path}.${key}` : key);
    },
  });
  return { trpc: node() };
});
vi.mock("wouter", () => ({ Link: ({ href, children }: any) => React.createElement("a", { href }, children) }));
import AdminKanban from "./AdminKanban";
let host: HTMLDivElement;
let root: Root;
function button(text: string, scope: ParentNode = host) {
  const found = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(x => x.textContent?.trim() === text);
  expect(found, text).toBeTruthy(); return found!;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network forbidden in layout tests"); }));
  mock.queries = []; mock.mutations = [];
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root.render(<AdminKanban />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); expect(fetch).not.toHaveBeenCalled(); expect(mock.mutations).toEqual([]); vi.unstubAllGlobals(); });
describe("Booking Pipeline full-width workspace", () => {
  it("places one horizontal filter section before the full-width board without a right rail", () => {
    const controls = host.querySelector('[aria-label="Booking board scope"]')!;
    const board = host.querySelector('main[aria-label="Booking stage board"]')!;
    expect(controls.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelectorAll('[aria-label="Booking board scope"]')).toHaveLength(1);
    expect(board.parentElement?.classList.contains("portal-v2-workspace-single")).toBe(true);
    expect(host.querySelector('aside[aria-label="Booking filters and stage scope"]')).toBeNull();
    expect(controls.querySelectorAll("#pipeline-search")).toHaveLength(1);
    expect(board.textContent).toContain("First Traveller"); expect(board.textContent).toContain("Second Traveller");
  });
  it("retains stage visibility and restore controls above the board", async () => {
    const controls = host.querySelector('[aria-label="Booking board scope"]')!;
    await act(async () => button("Query (1)", controls).click());
    expect(host.querySelector('[aria-label="Booking stage board"]')?.textContent).not.toContain("Second Traveller");
    await act(async () => button("Show all", controls).click());
    expect(host.querySelector('[aria-label="Booking stage board"]')?.textContent).toContain("Second Traveller");
  });
  it("keeps archived-stage loading on the existing Show all stages control", async () => {
    expect(mock.queries.find(x => x.path === "bookings.all")?.input).toMatchObject({ stages: expect.arrayContaining(["New Booking", "Query"]) });
    await act(async () => button("Show all stages").click());
    expect(mock.queries.filter(x => x.path === "bookings.all").at(-1)?.input).toEqual({});
    expect(host.querySelector('[aria-label="Booking stage board"]')?.textContent).toContain("Cancelled");
  });
  it("retains existing export controls without creating or downloading an export on render", () => {
    expect(button("Export history")).toBeTruthy();
    expect(button("Export new PTS bookings").disabled).toBe(true);
    expect(host.querySelector('[aria-label="Booking stage board"] a[href="/bookings/701"]')).toBeTruthy();
  });
});
