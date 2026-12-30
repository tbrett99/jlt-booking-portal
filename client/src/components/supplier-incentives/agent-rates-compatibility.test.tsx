// @vitest-environment happy-dom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep the page, forms, preparation hook, actor/query hooks, Radix tabs/dialogs,
// cards and attachment controls real. Only external auth and RPCs are doubled.
const remote = vi.hoisted(() => ({
  user: null as any,
  list: vi.fn(),
  get: vi.fn(),
  supplierList: vi.fn(),
  supplierGet: vi.fn(),
  auth: vi.fn(),
  prepare: vi.fn(),
  prepareOptions: null as any,
  forbidden: vi.fn(() => {
    throw new Error("Unexpected external operation");
  }),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: remote.user, loading: false, error: null }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        auth: { me: { query: remote.auth } },
        supplierIncentives: {
          list: { query: remote.list },
          get: { query: remote.get },
          attachment: { query: remote.forbidden },
        },
        suppliers: {
          list: { query: remote.supplierList },
          get: { query: remote.supplierGet },
        },
      },
    }),
    supplierIncentives: {
      prepareDrafts: {
        useMutation: (options: any) => {
          remote.prepareOptions = options;
          return { mutateAsync: remote.prepare, isPending: false };
        },
      },
    },
  },
}));

import Incentives from "@/pages/Incentives";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import {
  buildSupplierIncentiveList,
  RATE_CATEGORY_LABELS,
  supplierIncentiveInputSchema,
  type SupplierIncentive,
  type SupplierIncentiveInput,
} from "@shared/supplier-incentives";
import { supplierOfferImportInputSchema } from "@shared/supplier-offer-import";
import { OfferForm } from "./OfferForm";
import { OfferAccess, OfferCard } from "./OfferUi";
import { draftError, emptyOffer, inputFrom, normalizeOffer } from "./model";
import { useOfferPreparation } from "./PrepareOffers";
import { useOfferActor } from "./useOwnedQuery";

const AS_OF = new Date("2026-12-23T12:00:00Z");
function human(id = 71, role = "agent") {
  return {
    id,
    openId: `rates-fixture-${id}`,
    role,
    portalStatus: "active",
    isActive: true,
    readOnly: false,
    mustChangePassword: false,
  };
}
function offer(
  index = 1,
  overrides: Partial<SupplierIncentive> = {}
): SupplierIncentive {
  return {
    ...emptyOffer(723, "Fixture supplier"),
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Saved offer ${String(index).padStart(2, "0")}`,
    details: "Saved complete benefit and conditions",
    eligibility: "Confirm agent eligibility with the provider",
    accessInstructions: "Use the confirmed provider contact",
    accessUrl: "https://offers.example.test/rates",
    status: "published",
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: "2026-12-01T12:00:00Z",
    ...overrides,
  };
}
function external(index = 1, overrides: Partial<SupplierIncentive> = {}) {
  return offer(index, {
    supplierId: null,
    supplierName: "Fixture car hire provider",
    sourceType: "external_provider",
    offerType: "agent_rate",
    rateCategory: "car_hire",
    details:
      "Includes retained Brand Alpha and Brand Beta descriptors. Conditions apply.",
    destinations: ["France"],
    ...overrides,
  });
}
const catalogue = () => [
  ...Array.from({ length: 15 }, (_, i) => external(i + 1)),
  external(16, {
    supplierName: "Fixture ferry provider",
    rateCategory: "ferries",
    destinations: ["Spain"],
    title: "Ferry programme",
  }),
  external(17, {
    supplierName: "Fixture rail provider",
    rateCategory: "rail",
    destinations: ["Japan"],
    title: "Rail programme",
    bookingFrom: "2026-12-28",
  }),
  offer(18, {
    sourceType: "hotel_group",
    supplierId: null,
    supplierName: "Legacy hotel group",
    offerType: "agent_rate",
    title: "Legacy hotel rate",
  }),
  offer(19, { title: "Supplier incentive" }),
  offer(20, {
    offerType: "customer_promotion",
    title: "Customer promotion only",
  }),
];
function deferred<T = any>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
let host: HTMLDivElement;
let root: Root;
let current: SupplierIncentiveInput;
let supplierVerified: ReturnType<typeof vi.fn>;
let preparationLock: { current: boolean };
function FormHarness({
  initial,
  pending = false,
}: {
  initial: SupplierIncentiveInput;
  pending?: boolean;
}) {
  const [value, setValue] = useState(initial);
  current = value;
  return (
    <OfferForm
      offer={value}
      actorKey="form-fixture"
      pending={pending}
      onChange={setValue}
      onSupplierVerified={supplierVerified}
    />
  );
}
function PreparationHarness() {
  const actor = useOfferActor();
  return useOfferPreparation(actor, false, remote.forbidden, preparationLock)
    .view;
}
async function render(child: React.ReactNode, locked = false) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider
        value={{ locked, retainedUser: remote.user }}
      >
        {child}
      </PortalSessionContext.Provider>
    )
  );
}
const text = () => document.body.textContent ?? "";
function button(label: string, scope: ParentNode = document) {
  const node = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === label);
  expect(node, `Expected actual button: ${label}`).toBeTruthy();
  return node!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function tab(label: string) {
  const node = button(label);
  expect(node.getAttribute("role")).toBe("tab");
  await act(async () => {
    node.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
    node.click();
  });
  expect(node.getAttribute("aria-selected")).toBe("true");
}
async function select(id: string, value: string) {
  const node = document.getElementById(id) as HTMLSelectElement;
  expect(node, id).toBeTruthy();
  await act(async () => {
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function fill(id: string, value: string) {
  const node = document.getElementById(id) as HTMLInputElement;
  expect(node, id).toBeTruthy();
  await act(async () => {
    const prototype =
      node.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  remote.list.mockReset();
  remote.get.mockReset();
  remote.prepare.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AS_OF);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", remote.forbidden);
  remote.user = human();
  remote.list.mockImplementation(async input =>
    buildSupplierIncentiveList(catalogue(), input, AS_OF)
  );
  remote.get.mockResolvedValue(external());
  remote.auth.mockImplementation(async () => remote.user);
  remote.supplierList.mockResolvedValue({
    suppliers: [],
    total: 0,
    totalPages: 0,
    page: 1,
  });
  remote.supplierGet.mockImplementation(async ({ id }) => ({
    id,
    name: "Fixture supplier",
    isActive: 1,
  }));
  remote.prepare.mockResolvedValue({ drafts: [], warnings: [] });
  supplierVerified = vi.fn();
  preparationLock = { current: false };
  window.history.replaceState({}, "", "/incentives");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState({}, "", "/");
  expect(remote.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Agent Rates catalogue compatibility", () => {
  it("retains existing list filters with new browse defaults and accepts legacy results without category metadata", async () => {
    remote.list.mockImplementation(async input => {
      const result = buildSupplierIncentiveList([offer()], input, AS_OF);
      delete result.categories;
      return result;
    });
    await render(<Incentives />);
    expect(remote.list).toHaveBeenCalledWith({
      search: undefined,
      supplierKey: undefined,
      offerType: undefined,
      destination: undefined,
      availability: "all",
      sortBy: "newest",
      page: 1,
      pageSize: 12,
    });
    expect(button("All offers").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(
      (document.getElementById("offer-category") as HTMLSelectElement).options
    ).toHaveLength(1);
    expect(host.querySelector("article")!.textContent).not.toMatch(
      /Last checked|Other|Not provided/
    );
  });

  it("provides keyboard-accessible prominent tabs controlling the actual shared catalogue panel", async () => {
    await render(<Incentives />);
    const rates = button("Agent Rates");
    const all = button("All offers");
    expect(rates.className).toContain("min-h-11");
    expect(
      document.querySelector('[role="tablist"]')?.getAttribute("aria-label")
    ).toBe("Offer catalogue");
    await act(async () => {
      all.focus();
      all.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      );
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(rates);
    expect(rates.getAttribute("aria-selected")).toBe("true");
    const panel = document.getElementById(
      rates.getAttribute("aria-controls")!
    )!;
    expect(panel.getAttribute("role")).toBe("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(rates.id);
    expect(panel.querySelector("#offer-category")).not.toBeNull();
    expect(panel.querySelector("article")).not.toBeNull();
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ offerType: "agent_rate", page: 1 })
    );
  });

  it("keeps provider, destination and category filters and resets pagination when selecting Agent Rates", async () => {
    await render(<Incentives />);
    // Use the catalogue's actual stable source key, not a client-generated identity.
    const provider = Array.from(
      (document.getElementById("offer-supplier") as HTMLSelectElement).options
    ).find(item => item.textContent === "Fixture car hire provider")!;
    await select("offer-supplier", provider.value);
    await select("offer-destination", "France");
    await select("offer-category", "car_hire");
    await click("Next offers");
    expect(text()).toContain("Page 2 of 2");
    await tab("Agent Rates");
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        supplierKey: provider.value,
        destination: "France",
        rateCategory: "car_hire",
        offerType: "agent_rate",
        page: 1,
      })
    );
    expect(text()).toContain("Page 1 of 2");
    expect(host.querySelectorAll("article")).toHaveLength(12);
    await click("Clear filters");
    expect(remote.list.mock.calls.at(-1)![0]).not.toHaveProperty(
      "rateCategory"
    );
    expect(button("All offers").getAttribute("aria-selected")).toBe("true");
    expect(
      (document.getElementById("offer-destination") as HTMLSelectElement).value
    ).toBe("");
  });

  it("uses full-visible-catalogue category choices and retained brand details search without inventing Other", async () => {
    await render(<Incentives />);
    await tab("Agent Rates");
    await select("offer-category", "car_hire");
    await fill("offer-search", "Brand Beta");
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: "Brand Beta",
        rateCategory: "car_hire",
        page: 1,
      })
    );
    expect(text()).toContain("15 published offers");
    const choices = Array.from(
      (document.getElementById("offer-category") as HTMLSelectElement).options
    ).map(item => item.value);
    expect(choices).toEqual(
      expect.arrayContaining(["car_hire", "ferries", "rail"])
    );
    expect(choices).not.toContain("other");
    expect(choices).not.toContain("hotels");
    expect(
      (document.getElementById("offer-supplier") as HTMLSelectElement)
        .textContent
    ).toContain("Legacy hotel group");
    expect(
      (document.getElementById("offer-destination") as HTMLSelectElement)
        .textContent
    ).toContain("Japan");
  });

  it("retains incentive/customer promotion filters and legacy hotel rates with no category", async () => {
    await render(<Incentives />);
    await select("offer-type", "customer_promotion");
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.querySelector("article")!.textContent).toContain(
      "Customer promotion only"
    );
    await select("offer-type", "incentive");
    expect(host.querySelector("article")!.textContent).toContain(
      "Supplier incentive"
    );
    await tab("Agent Rates");
    await fill("offer-search", "Legacy hotel");
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.querySelector("article")!.textContent).toContain(
      "Legacy hotel rate"
    );
    expect(host.querySelector("article")!.textContent).not.toContain("Hotels");
    expect(remote.get).not.toHaveBeenCalled();
    expect(remote.prepare).not.toHaveBeenCalled();
  });

  it("preserves valid supplier and offer deep links alongside read-only Agent Rates/category filters", async () => {
    const saved = external(1, {
      sourceType: "supplier",
      supplierId: 723,
      supplierName: "Fixture supplier",
    });
    window.history.replaceState(
      {},
      "",
      `/incentives?supplierId=723&offerId=${saved.id}`
    );
    remote.list.mockImplementation(async input =>
      buildSupplierIncentiveList([saved], input, AS_OF)
    );
    remote.get.mockResolvedValue(saved);
    await render(<Incentives />);
    expect(remote.get).toHaveBeenCalledWith({ id: saved.id });
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!
        .click()
    );
    await tab("Agent Rates");
    await select("offer-category", "car_hire");
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        supplierKey: "supplier:723",
        offerType: "agent_rate",
        rateCategory: "car_hire",
      })
    );
    expect(remote.get).toHaveBeenCalledTimes(1);
    expect(remote.prepare).not.toHaveBeenCalled();
  });

  it("rejects late responses from previous category, actor and lock states and discards old actor category choices", async () => {
    await render(<Incentives />);
    const oldCategory = deferred();
    remote.list.mockReturnValueOnce(oldCategory.promise);
    await select("offer-category", "car_hire");
    await select("offer-category", "rail");
    expect(text()).toContain("Rail programme");
    await act(async () =>
      oldCategory.resolve(
        buildSupplierIncentiveList(
          [external(99, { title: "LATE CATEGORY" })],
          {},
          AS_OF
        )
      )
    );
    expect(text()).not.toContain("LATE CATEGORY");
    const oldActor = deferred();
    remote.list.mockReturnValueOnce(oldActor.promise);
    await select("offer-category", "ferries");
    remote.user = human(72);
    const nextActor = deferred();
    remote.list.mockReturnValueOnce(nextActor.promise);
    await render(<Incentives />);
    expect(
      (document.getElementById("offer-category") as HTMLSelectElement)
        .textContent
    ).not.toContain("Car hire");
    await act(async () =>
      oldActor.resolve(
        buildSupplierIncentiveList(
          [external(98, { title: "OLD ACTOR" })],
          {},
          AS_OF
        )
      )
    );
    expect(text()).not.toContain("OLD ACTOR");
    await render(<Incentives />, true);
    await act(async () =>
      nextActor.resolve(
        buildSupplierIncentiveList(
          [external(97, { title: "LOCKED LATE" })],
          {},
          AS_OF
        )
      )
    );
    expect(text()).not.toContain("LOCKED LATE");
    expect(host.querySelector("article")).toBeNull();
  });

  it("shows honest read errors on a category read with explicit retry only", async () => {
    await render(<Incentives />);
    remote.list.mockRejectedValueOnce(new Error("PRIVATE STORAGE ERROR"));
    await select("offer-category", "rail");
    expect(text()).toContain("read error, not an empty catalogue");
    expect(text()).not.toContain("PRIVATE STORAGE ERROR");
    expect(text()).not.toContain("No live or upcoming offers found");
    const calls = remote.list.mock.calls.length;
    await act(async () => {
      await Promise.resolve();
    });
    expect(remote.list).toHaveBeenCalledTimes(calls);
    await click("Retry offers");
    expect(text()).toContain("Rail programme");
    expect(text()).toContain("Upcoming — starts 28 Dec 2026");
  });
});

describe("saved external provider presentation", () => {
  it.each(["car_hire", "ferries", "rail", "attractions"] as const)(
    "labels %s without misclassifying the provider as a hotel",
    async rateCategory => {
      const saved = external(1, {
        supplierName: "External programme",
        rateCategory,
        lastChecked: "2026-12-20",
      });
      await render(<OfferCard offer={saved} onSelect={remote.forbidden} />);
      expect(text()).toContain("Standalone programme");
      expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
      expect(text()).toContain(RATE_CATEGORY_LABELS[rateCategory]);
      expect(text()).not.toMatch(/hotel|Last checked|Sustainability rating/i);
      await render(<OfferAccess offer={saved} />);
      expect(text()).toContain("Last checked20 Dec 2026");
      expect(text()).toContain("not a guarantee of current eligibility");
      expect(text()).not.toMatch(/hotel|Sustainability rating/i);
      expect(
        host.querySelector("time")?.closest(".space-y-1")?.textContent
      ).not.toMatch(/verified/i);
      expect(text()).toContain("Standalone programme");
      expect(text()).toContain("not linked to a Supplier Directory record");
      expect(text()).toContain("grant a new supplier login");
      expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
      expect(host.querySelector("time")?.dateTime).toBe("2026-12-20");
      expect(host.querySelector('a[href="/suppliers"]')).toBeNull();
      expect(remote.get).not.toHaveBeenCalled();
    }
  );

  it("shows sustainability only when saved for hotel entries and never manufactures last-checked metadata", async () => {
    await render(<OfferAccess offer={external()} />);
    expect(text()).not.toMatch(
      /Sustainability rating|Last checked|Not provided/
    );
    await render(
      <OfferAccess
        offer={external(1, {
          rateCategory: "hotels",
          sustainabilityRating: "Known fixture rating",
        })}
      />
    );
    expect(text()).toContain("Known fixture rating");
    await render(
      <OfferAccess
        offer={external(1, { sustainabilityRating: "NOT A HOTEL RATING" })}
      />
    );
    expect(text()).not.toContain("NOT A HOTEL RATING");
  });
});

describe("actual manual OfferForm metadata compatibility", () => {
  it("adds a third manual-only source with agent-rate restriction and no supplier identity or category inference", async () => {
    await render(<FormHarness initial={emptyOffer(723, "Fixture supplier")} />);
    await select("admin-offer-source", "external_provider");
    expect(current).toMatchObject({
      sourceType: "external_provider",
      supplierId: null,
      supplierName: "",
      offerType: "incentive",
      sustainabilityRating: null,
    });
    expect(current).not.toHaveProperty("rateCategory");
    expect(current).not.toHaveProperty("lastChecked");
    expect(supplierVerified).toHaveBeenCalledWith(null);
    expect(text()).toContain("External provider name *");
    expect(text()).toContain("Standalone programme");
    expect(text()).toContain("not linked to a Supplier Directory record");
    expect(text()).toContain("does not create a supplier record");
    expect(text()).toContain("publishing does not grant a login");
    expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
    expect(
      host.querySelector('label[for="admin-offer-sustainability"]')
    ).toBeNull();
    expect(
      (
        document.getElementById("admin-offer-type") as HTMLSelectElement
      ).querySelector<HTMLOptionElement>('[value="incentive"]')!.disabled
    ).toBe(false);
    expect(
      (
        document.getElementById("admin-offer-type") as HTMLSelectElement
      ).querySelector<HTMLOptionElement>('[value="customer_promotion"]')!
        .disabled
    ).toBe(true);
    await fill("admin-offer-group-name", "Fixture ferry programme");
    await fill("admin-offer-title", "Reviewed ferry benefit");
    expect(draftError(normalizeOffer(current))).toBeNull();
    expect(
      supplierIncentiveInputSchema.safeParse(normalizeOffer(current)).success
    ).toBe(true);
    expect(remote.prepare).not.toHaveBeenCalled();
  });

  it("round-trips category and actual check date and removes cleared optional fields instead of adding nulls", async () => {
    await render(<FormHarness initial={inputFrom(external())} />);
    await select("admin-offer-category", "ferries");
    await fill("admin-offer-last-checked", "2026-12-20");
    expect(normalizeOffer(current)).toMatchObject({
      rateCategory: "ferries",
      lastChecked: "2026-12-20",
    });
    expect(text()).toContain("not a guarantee of current");
    await select("admin-offer-category", "");
    await fill("admin-offer-last-checked", "");
    expect(current).not.toHaveProperty("rateCategory");
    expect(current).not.toHaveProperty("lastChecked");
    expect(inputFrom(current)).not.toHaveProperty("lastChecked");
    expect(normalizeOffer(current)).not.toHaveProperty("rateCategory");
  });

  it("retains legacy hotel identity and known rating without assigning a category or check date", async () => {
    const legacy = inputFrom(
      offer(1, {
        supplierId: null,
        sourceType: "hotel_group",
        supplierName: "Legacy group",
        offerType: "agent_rate",
        sustainabilityRating: "Recorded rating",
      })
    );
    await render(<FormHarness initial={legacy} />);
    expect(text()).toContain("Hotel / group name *");
    expect(text()).toContain("Standalone programme");
    expect(text()).toContain("not linked to a Supplier Directory record");
    expect(text()).not.toMatch(/not directly contracted|non-contracted/i);
    expect(
      (
        document.getElementById(
          "admin-offer-sustainability"
        ) as HTMLInputElement
      ).value
    ).toBe("Recorded rating");
    await fill("admin-offer-title", "Edited legacy title");
    expect(normalizeOffer(current)).toMatchObject({
      sourceType: "hotel_group",
      sustainabilityRating: "Recorded rating",
    });
    expect(current).not.toHaveProperty("rateCategory");
    expect(current).not.toHaveProperty("lastChecked");
  });

  it("permits only known hotel sustainability and clears it when reclassifying an external hotel as transport", async () => {
    await render(<FormHarness initial={inputFrom(external())} />);
    await select("admin-offer-category", "hotels");
    await fill("admin-offer-sustainability", "Confirmed fixture rating");
    expect(normalizeOffer(current).sustainabilityRating).toBe(
      "Confirmed fixture rating"
    );
    await select("admin-offer-category", "rail");
    expect(current.sustainabilityRating).toBeNull();
    expect(document.getElementById("admin-offer-sustainability")).toBeNull();
    await select("admin-offer-source", "supplier");
    expect(document.getElementById("linked-supplier-search")).not.toBeNull();
    expect(current.rateCategory).toBe("rail");
  });

  it("disables all actual editing controls while pending and explains upcoming publication correctly", async () => {
    await render(<FormHarness initial={inputFrom(external())} pending />);
    expect(host.querySelector("fieldset")!.disabled).toBe(true);
    expect(text()).toContain(
      "visible ahead of a future booking window as Upcoming"
    );
    expect(text()).not.toContain("appear only within their booking window");
    expect(
      (document.getElementById("admin-offer-status") as HTMLSelectElement)
        .textContent
    ).toContain("live or upcoming");
  });
});

describe("editable model compatibility", () => {
  it("preserves every old editable key exactly and strips saved-only metadata", () => {
    const old = {
      ...emptyOffer(723, "Fixture supplier"),
      title: "Legacy draft",
    };
    expect(inputFrom(old)).toEqual(old);
    expect(normalizeOffer(old)).toEqual(old);
    expect(
      inputFrom({
        ...old,
        id: "saved-only",
        attachments: [],
        importSourceKey: "a".repeat(64),
      } as SupplierIncentiveInput)
    ).toEqual(old);
    expect(Object.keys(emptyOffer())).not.toContain("rateCategory");
    expect(Object.keys(emptyOffer())).not.toContain("lastChecked");
  });

  it("preserves new optional metadata through edit/normalize but not import keys or attachments", () => {
    const saved = external(1, {
      lastChecked: "2026-12-20",
      importSourceKey: "a".repeat(64),
      attachments: [],
    });
    const input = inputFrom(saved);
    expect(input).toMatchObject({
      rateCategory: "car_hire",
      lastChecked: "2026-12-20",
    });
    expect(input).not.toHaveProperty("id");
    expect(input).not.toHaveProperty("attachments");
    expect(input).not.toHaveProperty("importSourceKey");
    expect(normalizeOffer(input)).toEqual(input);
    expect(input.destinations).not.toBe(saved.destinations);
  });

  it("rejects invalid external identity/type and impossible check dates without inventing verified dates", () => {
    expect(draftError(inputFrom(external(1, { supplierId: 723 })))).toContain(
      "without a supplier link"
    );
    expect(draftError(inputFrom(external(1, { supplierName: "" })))).toContain(
      "external provider name"
    );
    expect(
      draftError(inputFrom(external(1, { offerType: "customer_promotion" })))
    ).toContain("agent rates only");
    expect(
      draftError(inputFrom(external(1, { offerType: "incentive" })))
    ).toBeNull();
    for (const lastChecked of ["2026-02-30", "2026-13-01", "20/12/2026"])
      expect(draftError(inputFrom(external(1, { lastChecked })))).toContain(
        "valid calendar dates"
      );
    expect(
      draftError(inputFrom(external(1, { lastChecked: "2026-12-20" })))
    ).toBeNull();
  });
});

describe("unchanged two-kind AI preparation authority", () => {
  it("offers only existing supplier/hotel sources and submits the old exact two-kind payload without new metadata", async () => {
    remote.user = human(71, "admin");
    await render(<PreparationHarness />);
    await click("Prepare from supplier material");
    const source = document.getElementById(
      "prepare-offer-source"
    ) as HTMLSelectElement;
    expect(Array.from(source.options).map(item => item.value)).toEqual([
      "supplier",
      "hotel_group",
    ]);
    await select("prepare-offer-source", "hotel_group");
    await fill("prepare-offer-group", "Fixture hotel group");
    await fill("prepare-offer-text", "Exact bounded source text");
    await click("Prepare drafts");
    expect(remote.auth).toHaveBeenCalledTimes(1);
    expect(remote.prepareOptions).toEqual({ retry: false });
    expect(remote.prepare).toHaveBeenCalledWith({
      source: {
        supplierId: null,
        supplierName: "Fixture hotel group",
        sourceType: "hotel_group",
      },
      text: "Exact bounded source text",
      files: [],
    });
    expect(
      supplierOfferImportInputSchema.safeParse(remote.prepare.mock.calls[0][0])
        .success
    ).toBe(true);
    expect(
      supplierOfferImportInputSchema.safeParse({
        source: {
          supplierId: null,
          supplierName: "External",
          sourceType: "external_provider",
        },
        text: "Source",
        files: [],
      }).success
    ).toBe(false);
    expect(preparationLock.current).toBe(false);
  });
});
