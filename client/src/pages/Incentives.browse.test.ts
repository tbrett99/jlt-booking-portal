// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as any,
  locked: false,
  list: vi.fn(),
  get: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in browse tests");
  }),
  mutation: vi.fn(() => {
    throw new Error("Browse must not mutate");
  }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: state.user, loading: false, error: null }),
}));
vi.mock("@/contexts/PortalSessionContext", () => ({
  usePortalSessionLock: () => ({
    locked: state.locked,
    retainedUser: state.user,
  }),
}));
vi.mock("@/pages/business/BusinessStaffPortalLayout", () => ({
  useBusinessStaffPortalAuthority: () => null,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        supplierIncentives: {
          list: { query: state.list },
          get: { query: state.get },
          save: { mutate: state.mutation },
          archive: { mutate: state.mutation },
        },
      },
    }),
  },
}));
import Incentives from "./Incentives";
import { emptyOffer } from "@/components/supplier-incentives/model";
import {
  buildSupplierIncentiveList,
  type SupplierIncentive,
} from "@shared/supplier-incentives";

const now = new Date("2026-12-30T12:00:00Z");
let root: Root;
let container: HTMLDivElement;
let catalogue: SupplierIncentive[];
function human(id = 101) {
  return {
    id,
    openId: `agent-${id}`,
    role: "agent",
    isActive: true,
    portalStatus: "active",
    readOnly: false,
    mustChangePassword: false,
  };
}
function offer(
  index: number,
  overrides: Partial<SupplierIncentive> = {}
): SupplierIncentive {
  return {
    ...emptyOffer(
      index % 2 ? 723 : 724,
      index % 2 ? "Alpha Travel" : "Zulu Travel"
    ),
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Offer ${String(index).padStart(2, "0")}`,
    details: "Synthetic winter benefit",
    eligibility: "Eligible agents",
    accessInstructions: "Contact supplier",
    status: "published",
    destinations: index % 2 ? ["Spain"] : ["Japan"],
    rateCategory: index % 2 ? "hotels" : "travel_programmes",
    offerType: index % 2 ? "agent_rate" : "incentive",
    bookingFrom: index % 2 ? null : "2027-01-01",
    bookingUntil: index === 1 ? "2026-12-30" : "2027-06-30",
    bookingCode: "PRIVATE-NOT-IN-LIST",
    createdAt: `2026-12-${String(index).padStart(2, "0")}T12:00:00.000Z`,
    updatedAt:
      index === 1 ? "2026-12-30T12:00:00.000Z" : "2026-12-20T12:00:00.000Z",
    ...overrides,
  };
}
async function render() {
  await act(async () => {
    root.render(React.createElement(Incentives));
  });
}
function titles() {
  return [...container.querySelectorAll("article h2")].map(x => x.textContent);
}
function button(text: string) {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(x => x.textContent?.trim() === text);
  expect(found, text).toBeTruthy();
  return found!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
async function select(id: string, value: string) {
  const input = document.getElementById(id) as HTMLSelectElement;
  expect(input, id).toBeTruthy();
  await act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function search(value: string) {
  const input = document.getElementById("offer-search") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: any) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  state.user = human();
  state.locked = false;
  catalogue = Array.from({ length: 16 }, (_, i) => offer(i + 1));
  state.list.mockImplementation(async input =>
    buildSupplierIncentiveList(catalogue, input, now)
  );
  state.get.mockImplementation(async ({ id }) =>
    catalogue.find(x => x.id === id)
  );
  window.history.replaceState({}, "", "/incentives");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  expect(state.mutation).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("offers browse controls against the real catalogue builder", () => {
  it("defaults to newest added across the whole catalogue, includes upcoming and paginates without updatedAt promotion", async () => {
    await render();
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        availability: "all",
        sortBy: "newest",
        page: 1,
        pageSize: 12,
      })
    );
    expect(titles()).toEqual(
      Array.from(
        { length: 12 },
        (_, i) => `Offer ${String(16 - i).padStart(2, "0")}`
      )
    );
    expect(container.textContent).toContain("16 published offers");
    expect(container.textContent).toContain("Newest added first");
    expect(container.textContent).toContain("Upcoming — starts 1 Jan 2027");
    expect(container.textContent).not.toContain("PRIVATE-NOT-IN-LIST");
    await click("Next offers");
    expect(titles()).toEqual(["Offer 04", "Offer 03", "Offer 02", "Offer 01"]);
    expect(container.textContent).toContain("Page 2 of 2");
    await click("Previous offers");
    expect(titles()[0]).toBe("Offer 16");
  });
  it("filters live now and upcoming separately with truthful count and status", async () => {
    await render();
    await select("offer-availability", "live");
    expect(titles()).toEqual([
      "Offer 15",
      "Offer 13",
      "Offer 11",
      "Offer 09",
      "Offer 07",
      "Offer 05",
      "Offer 03",
      "Offer 01",
    ]);
    expect(container.textContent).toContain("8 published offers · Live now");
    await select("offer-availability", "upcoming");
    expect(titles()).toEqual([
      "Offer 16",
      "Offer 14",
      "Offer 12",
      "Offer 10",
      "Offer 08",
      "Offer 06",
      "Offer 04",
      "Offer 02",
    ]);
    expect(container.textContent).toContain("8 published offers · Upcoming");
  });
  it("applies all existing filters together with availability and ordering", async () => {
    await render();
    await search("winter");
    await select("offer-supplier", "supplier:723");
    await select("offer-type", "agent_rate");
    await select("offer-destination", "Spain");
    await select("offer-category", "hotels");
    await select("offer-availability", "live");
    await select("offer-sort", "ending_soon");
    expect(state.list).toHaveBeenLastCalledWith({
      search: "winter",
      supplierKey: "supplier:723",
      offerType: "agent_rate",
      destination: "Spain",
      rateCategory: "hotels",
      availability: "live",
      sortBy: "ending_soon",
      page: 1,
      pageSize: 12,
    });
    expect(titles()[0]).toBe("Offer 01");
    expect(titles()).toHaveLength(8);
    expect(document.getElementById("offer-destination")!.textContent).toContain(
      "Japan"
    );
    expect(document.getElementById("offer-supplier")!.textContent).toContain(
      "Zulu Travel"
    );
  });
  it("changes to ending-soon and supplier order before pagination", async () => {
    await render();
    await click("Next offers");
    await select("offer-sort", "ending_soon");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ sortBy: "ending_soon", page: 1 })
    );
    expect(titles()[0]).toBe("Offer 01");
    await select("offer-sort", "supplier");
    expect(titles().slice(0, 8)).toEqual([
      "Offer 01",
      "Offer 03",
      "Offer 05",
      "Offer 07",
      "Offer 09",
      "Offer 11",
      "Offer 13",
      "Offer 15",
    ]);
    expect(container.textContent).toContain("Supplier A–Z");
  });
  it.each([
    ["offer-supplier", "supplier:723"],
    ["offer-type", "agent_rate"],
    ["offer-destination", "Spain"],
    ["offer-category", "hotels"],
    ["offer-availability", "upcoming"],
    ["offer-sort", "supplier"],
  ])("changing %s resets page two to page one", async (id, value) => {
    await render();
    await click("Next offers");
    await select(id, value);
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1 })
    );
    expect(container.textContent).not.toContain("Page 2 of");
  });
  it("search resets pagination and clearing restores all filters and newest-first defaults", async () => {
    await render();
    await click("Next offers");
    await search("Offer 03");
    expect(titles()).toEqual(["Offer 03"]);
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "Offer 03", page: 1 })
    );
    await select("offer-availability", "upcoming");
    await select("offer-sort", "supplier");
    expect(container.textContent).toContain("No upcoming offers found");
    await click("Clear filters");
    expect(state.list).toHaveBeenLastCalledWith({
      search: undefined,
      supplierKey: undefined,
      offerType: undefined,
      destination: undefined,
      availability: "all",
      sortBy: "newest",
      page: 1,
      pageSize: 12,
    });
    expect(
      (document.getElementById("offer-search") as HTMLInputElement).value
    ).toBe("");
    expect(
      (document.getElementById("offer-sort") as HTMLSelectElement).value
    ).toBe("newest");
    expect(
      (document.getElementById("offer-availability") as HTMLSelectElement).value
    ).toBe("all");
    expect(titles()[0]).toBe("Offer 16");
  });
  it("clears selected detail when changing browse order and rejects its late response", async () => {
    const pending = deferred<any>();
    state.get.mockReturnValue(pending.promise);
    await render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>("article button")!.click();
    });
    expect(state.get).toHaveBeenCalledTimes(1);
    await select("offer-sort", "supplier");
    await act(async () => {
      pending.resolve(offer(16, { title: "LATE PRIVATE DETAIL" }));
    });
    expect(document.body.textContent).not.toContain("LATE PRIVATE DETAIL");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("preserves supplier deep links and Clear filters removes them", async () => {
    window.history.replaceState({}, "", "/incentives?supplierId=724");
    await render();
    expect(titles()).toHaveLength(8);
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: "supplier:724", sortBy: "newest" })
    );
    await click("Clear filters");
    expect(titles()).toHaveLength(12);
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: undefined })
    );
  });
  it("shows an honest read error for a failed filter request without automatic retry", async () => {
    await render();
    state.list.mockRejectedValue(new Error("Private backend detail"));
    await select("offer-availability", "live");
    expect(container.textContent).toContain(
      "read error, not an empty catalogue"
    );
    expect(container.textContent).not.toContain("Private backend detail");
    expect(container.textContent).not.toContain("No live offers found");
    expect(titles()).toEqual([]);
    expect(state.list).toHaveBeenCalledTimes(2);
  });
  it("ignores a late previous-filter response", async () => {
    const pending = deferred<any>();
    await render();
    state.list.mockReturnValueOnce(pending.promise);
    await select("offer-availability", "live");
    await select("offer-availability", "upcoming");
    await act(async () => {
      pending.resolve(
        buildSupplierIncentiveList(
          [offer(1, { title: "STALE LIVE FILTER" })],
          {},
          now
        )
      );
    });
    expect(container.textContent).not.toContain("STALE LIVE FILTER");
    expect(titles()).toHaveLength(8);
    expect(titles()[0]).toBe("Offer 16");
  });
  it("does not expose late filtered results after actor change or session lock", async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    await render();
    state.list.mockReturnValueOnce(first.promise);
    await select("offer-sort", "supplier");
    state.user = human(202);
    await render();
    await act(async () => {
      first.resolve(
        buildSupplierIncentiveList(
          [offer(1, { title: "OLD ACTOR OFFER" })],
          {},
          now
        )
      );
    });
    expect(container.textContent).not.toContain("OLD ACTOR OFFER");
    state.list.mockReturnValueOnce(second.promise);
    await select("offer-availability", "live");
    state.locked = true;
    await render();
    await act(async () => {
      second.resolve(
        buildSupplierIncentiveList(
          [offer(1, { title: "LOCKED OFFER" })],
          {},
          now
        )
      );
    });
    expect(container.textContent).not.toContain("LOCKED OFFER");
    expect(container.textContent).toContain("Locked or unavailable sessions");
    expect(titles()).toEqual([]);
  });
});
