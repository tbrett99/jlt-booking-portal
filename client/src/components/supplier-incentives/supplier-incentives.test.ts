// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  user: null as any,
  fresh: null as any,
  locked: false,
  staff: null as any,
  list: vi.fn(),
  get: vi.fn(),
  overview: vi.fn(),
  supplierList: vi.fn(),
  supplierGet: vi.fn(),
  auth: vi.fn(),
  save: vi.fn(),
  archive: vi.fn(),
  saveOptions: null as any,
  archiveOptions: null as any,
  existing: Object.fromEntries(
    [
      "create",
      "update",
      "uploadLogo",
      "uploadAttachment",
      "deleteAttachment",
      "scrapeWebsite",
      "analyseVideo",
    ].map(name => [name, vi.fn()])
  ),
  network: vi.fn(() => {
    throw new Error("Network forbidden in supplier incentives tests");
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
  useBusinessStaffPortalAuthority: () => state.staff,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        auth: { me: { query: state.auth } },
        supplierIncentives: {
          list: { query: state.list },
          get: { query: state.get },
          adminOverview: { query: state.overview },
        },
        suppliers: {
          list: { query: state.supplierList },
          get: { query: state.supplierGet },
        },
      },
    }),
    supplierIncentives: {
      save: {
        useMutation: (options: any) => {
          state.saveOptions = options;
          return { mutateAsync: state.save, isPending: false };
        },
      },
      archive: {
        useMutation: (options: any) => {
          state.archiveOptions = options;
          return { mutateAsync: state.archive, isPending: false };
        },
      },
    },
    suppliers: {
      ...Object.fromEntries(
        Object.keys(state.existing).map(name => [
          name,
          {
            useMutation: () => ({
              mutate: state.existing[name],
              mutateAsync: state.existing[name],
              isPending: false,
            }),
          },
        ])
      ),
      listAttachments: {
        useQuery: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
      },
    },
  },
}));
import Incentives from "@/pages/Incentives";
import AdminSupplierIncentives from "@/pages/admin/AdminSupplierIncentives";
import { SupplierFormDialog } from "@/pages/admin/SupplierFormDialog";
import { SupplierOffersSection } from "./SupplierOffersSection";
import { OfferAccess } from "./OfferUi";
import {
  draftError,
  emptyOffer,
  normalizeOffer,
  safeAccessUrl,
  supplierPreset,
} from "./model";
import {
  buildSupplierIncentiveList,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
let root: Root;
let container: HTMLDivElement;
function human(role = "admin", id = 101) {
  return {
    id,
    openId: `human-${id}`,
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
    ...emptyOffer(723, "Synthetic supplier"),
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `Synthetic offer ${index}`,
    details: "Verified fictional benefit",
    eligibility: "Eligible agents only; exclusions apply",
    accessInstructions:
      "Contact the offer team; follow existing access controls",
    status: "published",
    destinations: ["Spain"],
    bookingCode: null,
    accessUrl: "https://offers.example.test/rates",
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: "2026-12-01T12:00:00Z",
    ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: any) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function render(element: React.ReactNode) {
  await act(async () => {
    root.render(element);
  });
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}
function button(text: string) {
  const value = Array.from(
    document.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === text);
  expect(value, `button ${text}`).toBeTruthy();
  return value!;
}
async function click(text: string) {
  await act(async () => {
    button(text).click();
  });
}
async function fill(id: string, value: string) {
  const input = document.getElementById(id) as HTMLInputElement;
  expect(input, id).toBeTruthy();
  await act(async () => {
    const prototype =
      input.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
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
async function newHotel() {
  await click("Create offer");
  await select("admin-offer-source", "hotel_group");
  await fill("admin-offer-group-name", "Fictional hotel group");
  await fill("admin-offer-title", "Fictional hotel rate");
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        state.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        state.network();
      }
    }
  );
  state.user = human();
  state.fresh = state.user;
  state.locked = false;
  state.staff = null;
  state.auth.mockImplementation(async () => state.fresh);
  state.list.mockImplementation(async (input: any) =>
    buildSupplierIncentiveList(
      [offer()],
      input,
      new Date("2026-12-23T12:00:00Z")
    )
  );
  state.get.mockImplementation(async ({ id }: any) => offer(1, { id }));
  state.overview.mockResolvedValue({
    revision: 4,
    offers: [offer()],
    history: [],
  });
  state.supplierList.mockResolvedValue({
    suppliers: [{ id: 723, name: "Synthetic supplier", isActive: 1 }],
    total: 73,
    totalPages: 7,
    page: 1,
  });
  state.supplierGet.mockImplementation(async ({ id }: any) => ({
    id,
    name: "Current supplier label",
    isActive: 1,
  }));
  state.save.mockImplementation(async (input: any) => ({
    revision: input.expectedRevision + 1,
    offer: offer(2, input.offer),
  }));
  state.archive.mockResolvedValue({ revision: 5 });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  window.history.replaceState({}, "", "/");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  Object.values(state.existing).forEach(mock =>
    expect(mock).not.toHaveBeenCalled()
  );
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("current offer page", () => {
  it.each(["verified support", "in_notice"])(
    "keeps %s published viewing separate from offer management",
    async mode => {
      state.user = {
        ...human("agent", 303),
        ...(mode === "in_notice"
          ? { portalStatus: "in_notice" }
          : { impersonatedBy: 101, supportImpersonation: { grantId: 7 } }),
      };
      if (mode === "verified support")
        document.cookie = "is_impersonating=1; path=/";
      try {
        await render(React.createElement(Incentives));
        expect(container.textContent).toContain("1 current offer");
        expect(state.list).toHaveBeenCalledTimes(1);
        await act(async () =>
          container.querySelector<HTMLButtonElement>("article button")!.click()
        );
        expect(state.get).toHaveBeenCalledWith({ id: offer().id });
        expect(document.body.textContent).toContain(
          "No booking code is available to this account"
        );
        await render(React.createElement(AdminSupplierIncentives));
        expect(container.textContent).toContain(
          "Only an available full human administrator session"
        );
        expect(state.overview).not.toHaveBeenCalled();
        expect(state.save).not.toHaveBeenCalled();
        expect(state.archive).not.toHaveBeenCalled();
      } finally {
        document.cookie = "is_impersonating=; Max-Age=0; path=/";
      }
    }
  );
  it("filters and paginates the full server dataset with complete active choices", async () => {
    const catalog = Array.from({ length: 27 }, (_, index) =>
      offer(index + 1, {
        supplierId: index === 26 ? 99 : 723,
        supplierName: index === 26 ? "Last supplier" : "Synthetic supplier",
        destinations: index === 26 ? ["Japan"] : ["Spain"],
      })
    );
    state.user = human("agent");
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList(
        catalog,
        input,
        new Date("2026-12-23T12:00:00Z")
      )
    );
    await render(React.createElement(Incentives));
    expect(container.textContent).toContain("27 current offers");
    expect(document.getElementById("offer-supplier")!.textContent).toContain(
      "Last supplier"
    );
    expect(document.getElementById("offer-destination")!.textContent).toContain(
      "Japan"
    );
    await click("Next offers");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, pageSize: 12 })
    );
    await select("offer-destination", "Japan");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ destination: "Japan", page: 1 })
    );
    expect(container.textContent).toContain("Synthetic offer 27");
    await select("offer-type", "agent_rate");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        destination: "Japan",
        offerType: "agent_rate",
        page: 1,
      })
    );
    await click("Clear filters");
    await fill("offer-search", "Synthetic offer 27");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "Synthetic offer 27", page: 1 })
    );
    await select("offer-supplier", "supplier:99");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: "supplier:99" })
    );
    expect(state.get).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("shows loading then a genuine read error, not an empty catalogue", async () => {
    const pending = deferred<any>();
    state.list.mockReturnValue(pending.promise);
    await render(React.createElement(Incentives));
    expect(container.textContent).toContain("Loading current offers");
    await act(async () => pending.reject(new Error("private storage failure")));
    expect(container.textContent).toContain(
      "read error, not an empty catalogue"
    );
    expect(container.textContent).not.toContain("No current offers found");
    expect(container.textContent).not.toContain("private storage failure");
    expect(state.list).toHaveBeenCalledTimes(1);
  });
  it("shows an actual empty published catalogue without creating records", async () => {
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList(
        [
          offer(1, { status: "draft" }),
          offer(2, { bookingFrom: "2027-01-01" }),
          offer(3, { bookingUntil: "2026-12-22" }),
        ],
        input,
        new Date("2026-12-23T12:00:00Z")
      )
    );
    await render(React.createElement(Incentives));
    expect(container.textContent).toContain("No current offers found");
    expect(state.save).not.toHaveBeenCalled();
  });
  it("fetches selected detail only and presents non-contracted access with null-code help", async () => {
    const hotel = offer(1, {
      sourceType: "hotel_group",
      supplierId: null,
      supplierName: "Fictional hotel",
      offerType: "agent_rate",
      accessInstructions: "<script>not executable</script>\nContact the team",
    });
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList(
        [hotel],
        input,
        new Date("2026-12-23T12:00:00Z")
      )
    );
    state.get.mockResolvedValue(hotel);
    await render(React.createElement(Incentives));
    expect(state.get).not.toHaveBeenCalled();
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    expect(state.get).toHaveBeenCalledWith({ id: hotel.id });
    expect(document.body.textContent).toContain(
      "Not directly contracted with JLT"
    );
    expect(document.body.textContent).toContain(
      "No booking code is available to this account"
    );
    expect(document.body.textContent).toContain("Not provided");
    expect(document.body.querySelector("script")).toBeNull();
    const link = document.querySelector<HTMLAnchorElement>(
      'a[href="https://offers.example.test/rates"]'
    )!;
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
  });
  it("does not render stale detail after closing selection", async () => {
    const pending = deferred<any>();
    state.get.mockReturnValue(pending.promise);
    await render(React.createElement(Incentives));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[data-slot="dialog-close"]')!
        .click()
    );
    await act(async () =>
      pending.resolve(offer(1, { bookingCode: "LATE-PRIVATE-CODE" }))
    );
    expect(document.body.textContent).not.toContain("LATE-PRIVATE-CODE");
  });
  it("rejects late list and detail responses after account selection and lock", async () => {
    const late = deferred<any>();
    state.list.mockReturnValueOnce(late.promise);
    await render(React.createElement(Incentives));
    state.user = human("agent", 202);
    state.list.mockResolvedValue(
      buildSupplierIncentiveList(
        [offer(2)],
        {},
        new Date("2026-12-23T12:00:00Z")
      )
    );
    await render(React.createElement(Incentives));
    await act(async () =>
      late.resolve(
        buildSupplierIncentiveList(
          [offer(9)],
          {},
          new Date("2026-12-23T12:00:00Z")
        )
      )
    );
    expect(container.textContent).not.toContain("Synthetic offer 9");
    const detail = deferred<any>();
    state.get.mockReturnValue(detail.promise);
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    state.locked = true;
    await render(React.createElement(Incentives));
    await act(async () =>
      detail.resolve(offer(2, { bookingCode: "LOCKED-CODE" }))
    );
    expect(document.body.textContent).not.toContain("LOCKED-CODE");
  });
  it("rejects a late response after unmount", async () => {
    const late = deferred<any>();
    state.list.mockReturnValue(late.promise);
    await render(React.createElement(Incentives));
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () =>
      late.resolve(
        buildSupplierIncentiveList(
          [offer(9)],
          {},
          new Date("2026-12-23T12:00:00Z")
        )
      )
    );
    expect(container.textContent).toBe("");
  });
});
describe("explicit administration workspace", () => {
  it("creates an unfinished standalone draft with null supplier and unknown sustainability", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    expect(state.save).toHaveBeenCalledTimes(1);
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 4,
        offerId: null,
        offer: expect.objectContaining({
          supplierId: null,
          supplierName: "Fictional hotel group",
          offerType: "agent_rate",
          sourceType: "hotel_group",
          status: "draft",
          sustainabilityRating: null,
        }),
      })
    );
    expect(state.saveOptions.retry).toBe(false);
    expect(state.archiveOptions.retry).toBe(false);
  });
  it("publishes only via explicit status and button with required agent content", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await select("admin-offer-status", "published");
    expect(state.save).not.toHaveBeenCalled();
    await click("Publish offer");
    expect(container.textContent).toContain("Publishing requires");
    expect(state.save).not.toHaveBeenCalled();
    await fill("admin-offer-details", "Benefit");
    await fill("admin-offer-eligibility", "Eligible agents");
    await fill("admin-offer-instructions", "Contact the team");
    await click("Publish offer");
    expect(state.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        offer: expect.objectContaining({ status: "published" }),
      })
    );
  });
  it("disables pending controls and locks double-click before React pending state", async () => {
    const pending = deferred<any>();
    state.save.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    const saveButton = button("Save draft");
    await act(async () => {
      saveButton.click();
      saveButton.click();
    });
    expect(state.save).toHaveBeenCalledTimes(1);
    expect(button("Cancel editing").disabled).toBe(true);
    expect(
      (
        document.getElementById("admin-offer-title") as HTMLInputElement
      ).closest("fieldset")!.disabled
    ).toBe(true);
    await act(async () =>
      pending.resolve({
        revision: 5,
        offer: offer(2, {
          sourceType: "hotel_group",
          supplierId: null,
          offerType: "agent_rate",
          title: "Fictional hotel rate",
          status: "draft",
        }),
      })
    );
  });
  it("retains dirty input on conflict, refresh does not wipe it, and requires explicit reconciliation", async () => {
    state.save.mockRejectedValue({ data: { code: "CONFLICT" } });
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    expect(container.textContent).toContain("Your draft is kept");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    expect(button("Save draft").disabled).toBe(true);
    state.overview.mockResolvedValue({
      revision: 8,
      offers: [offer()],
      history: [],
    });
    await click("Refresh overview");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    await click("Keep draft & use current revision");
    expect(button("Save draft").disabled).toBe(false);
    expect(state.save).toHaveBeenCalledTimes(1);
  });
  it("does not automatically retry uncertain save and keeps the draft", async () => {
    state.save.mockRejectedValue(new Error("transport failed"));
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    await flush();
    expect(state.save).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("outcome could not be confirmed");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    expect(button("Save draft").disabled).toBe(true);
  });
  it("guards dirty cancel and replacement with a discard confirmation", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    vi.mocked(window.confirm).mockReturnValue(false);
    await click("Cancel editing");
    expect(document.getElementById("admin-offer-title")).not.toBeNull();
    await click("Create offer");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Discard unsaved offer changes")
    );
  });
  it("locks actor ownership before auth check and ignores a late mutation after account change", async () => {
    const pending = deferred<any>();
    state.save.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    state.user = human("admin", 303);
    state.fresh = state.user;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () =>
      pending.resolve({
        revision: 5,
        offer: offer(2, { title: "PRIVATE OLD ACCOUNT OFFER" }),
      })
    );
    expect(container.textContent).not.toContain("PRIVATE OLD ACCOUNT OFFER");
    expect(document.getElementById("admin-offer-title")).toBeNull();
  });
  it("does not submit when the fresh administrator is a different account", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    state.fresh = human("admin", 808);
    await click("Save draft");
    expect(state.save).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Nothing was submitted");
  });
  it("retains same-account draft while locked and rejects the pending response", async () => {
    const pending = deferred<any>();
    state.save.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    state.locked = true;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () =>
      pending.resolve({
        revision: 5,
        offer: offer(2, { title: "LATE-LOCKED" }),
      })
    );
    state.locked = false;
    await render(React.createElement(AdminSupplierIncentives));
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    expect(container.textContent).not.toContain("LATE-LOCKED");
    expect(button("Save draft").disabled).toBe(true);
  });
  it("archives with explicit confirmation and global revision, not supplier CRUD", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
        .find(value => value.textContent?.startsWith("Edit offer"))!
        .click()
    );
    await click("Archive saved offer");
    expect(state.archive).toHaveBeenCalledWith({
      id: offer().id,
      expectedRevision: 4,
    });
    expect(state.save).not.toHaveBeenCalled();
  });
  it("uses a strict preset and verifies current supplier label; search and pages are server-side", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/supplier-incentives?supplierId=723"
    );
    await render(React.createElement(AdminSupplierIncentives));
    expect(state.supplierGet).toHaveBeenCalledWith({ id: 723 });
    expect(container.textContent).toContain("Current supplier label");
    await click("Create offer");
    await fill("admin-offer-title", "Linked rate");
    await fill("linked-supplier-search", "Beyond first fifty");
    expect(state.supplierList).toHaveBeenLastCalledWith({
      search: "Beyond first fifty",
      page: 1,
      pageSize: 12,
    });
    await click("Next suppliers");
    expect(state.supplierList).toHaveBeenLastCalledWith({
      search: "Beyond first fifty",
      page: 2,
      pageSize: 12,
    });
    await click("Save draft");
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        offer: expect.objectContaining({
          supplierId: 723,
          supplierName: "Current supplier label",
        }),
      })
    );
  });
  it("denies non-human, delegated, readonly, inactive and non-admin editing", async () => {
    for (const user of [
      human("agent"),
      { ...human(), isBot: true },
      { ...human(), readOnly: true },
      { ...human(), isActive: false },
      { ...human(), portalStatus: "suspended" },
      { ...human(), supportImpersonation: true },
      { ...human(), businessStaffOnly: true },
    ]) {
      state.user = user;
      await render(React.createElement(AdminSupplierIncentives));
      expect(container.textContent).toContain(
        "Only an available full human administrator"
      );
      expect(container.textContent).not.toContain("Create offer");
    }
    expect(state.save).not.toHaveBeenCalled();
  });
});
describe("additional request ownership", () => {
  it("rejects late supplier verification for a previously selected record", async () => {
    const old = deferred<any>();
    state.supplierGet.mockImplementation(({ id }: any) =>
      id === 723
        ? old.promise
        : Promise.resolve({ id, name: "New selected supplier", isActive: 1 })
    );
    state.supplierList.mockResolvedValue({
      suppliers: [
        { id: 723, name: "Old choice", isActive: 1 },
        { id: 724, name: "New selected supplier", isActive: 1 },
      ],
      total: 2,
      totalPages: 1,
      page: 1,
    });
    await render(React.createElement(AdminSupplierIncentives));
    await click("Create offer");
    await fill("admin-offer-title", "Selected rate");
    await click("Old choice");
    await click("New selected supplier");
    await act(async () =>
      old.resolve({ id: 723, name: "LATE OLD SUPPLIER", isActive: 1 })
    );
    expect(container.textContent).not.toContain("LATE OLD SUPPLIER");
    await click("Save draft");
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        offer: expect.objectContaining({
          supplierId: 724,
          supplierName: "New selected supplier",
        }),
      })
    );
  });
  it("treats a selected-detail failure as an error and does not retry automatically", async () => {
    state.get.mockRejectedValue(new Error("detail failed"));
    await render(React.createElement(Incentives));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    expect(document.body.textContent).toContain(
      "This offer could not be loaded"
    );
    expect(document.body.textContent).not.toContain(
      "How to access / register / book"
    );
    expect(state.get).toHaveBeenCalledTimes(1);
  });
  it("prevents mutation after unmount during the preflight auth request", async () => {
    const pending = deferred<any>();
    state.auth.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await act(async () => button("Save draft").click());
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => pending.resolve(human()));
    expect(state.save).not.toHaveBeenCalled();
  });
  it("keeps a dirty draft after an explicit rejected save", async () => {
    state.save.mockRejectedValue({ data: { code: "BAD_REQUEST" } });
    await render(React.createElement(AdminSupplierIncentives));
    await newHotel();
    await click("Save draft");
    expect(container.textContent).toContain("This action was rejected");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Fictional hotel rate");
    expect(state.save).toHaveBeenCalledTimes(1);
  });
  it("blocks malformed preset creation and performs no numeric coercion read", async () => {
    window.history.replaceState(
      {},
      "",
      "/admin/supplier-incentives?supplierId=01"
    );
    await render(React.createElement(AdminSupplierIncentives));
    expect(container.textContent).toContain("Invalid supplierId preset");
    expect(button("Create offer").disabled).toBe(true);
    expect(state.supplierGet).not.toHaveBeenCalled();
  });
  it("blocks resource reads immediately if business-staff permission is absent", async () => {
    state.user = { ...human("agent"), businessStaffOnly: true };
    state.staff = {
      managed: true,
      active: true,
      membership: { id: 5, permissions: {} },
      owner: { id: 6 },
    };
    await render(React.createElement(Incentives));
    expect(state.list).not.toHaveBeenCalled();
    expect(container.textContent).toContain("available Portal session");
  });
});
describe("supplier editor read-only extension and plain text safety", () => {
  it("does not load overview for a closed editor or an unsaved supplier", async () => {
    await render(
      React.createElement(SupplierOffersSection, {
        open: false,
        supplierId: 723,
      })
    );
    expect(state.overview).not.toHaveBeenCalled();
    await render(
      React.createElement(SupplierOffersSection, {
        open: true,
        supplierId: null,
      })
    );
    expect(container.textContent).toContain("Save supplier first");
    expect(state.overview).not.toHaveBeenCalled();
  });
  it("uses current saved supplier ID in a new-tab management link without submitting the supplier draft", async () => {
    const supplier = {
      id: 723,
      name: "Saved supplier",
      credentialStage: 2,
      isActive: 1,
      categories: null,
      commission: null,
      imageUrl: null,
    } as any;
    await render(
      React.createElement(SupplierFormDialog, {
        open: true,
        editSupplier: supplier,
        onClose: vi.fn(),
        onSuccess: vi.fn(),
      })
    );
    await fill("supplier-name", "UNSAVED SUPPLIER DRAFT");
    const link = document.querySelector<HTMLAnchorElement>(
      'a[href="/admin/supplier-incentives?supplierId=723"]'
    )!;
    expect(link).toBeTruthy();
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(document.body.textContent).toContain("Synthetic offer 1");
    expect(document.body.textContent).toContain("published");
    link.addEventListener("click", event => event.preventDefault(), {
      once: true,
    });
    await act(async () =>
      link.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true })
      )
    );
    expect(
      (document.getElementById("supplier-name") as HTMLInputElement).value
    ).toBe("UNSAVED SUPPLIER DRAFT");
  });
  it("shows safe linked-offer read error separately from no offers", async () => {
    state.overview.mockRejectedValue(new Error("store failure"));
    await render(
      React.createElement(SupplierOffersSection, {
        open: true,
        supplierId: 723,
      })
    );
    expect(container.textContent).toContain(
      "read error, not an empty offer list"
    );
    expect(container.textContent).not.toContain("No offers are linked");
  });
  it("renders code only when returned and never renders raw HTML or unsafe website links", async () => {
    await render(
      React.createElement(OfferAccess, {
        offer: offer(1, {
          details: "<img src=x onerror=alert(1)>",
          bookingCode: "PERMITTED-CODE",
          accessUrl: "javascript:alert(1)",
        }),
      })
    );
    expect(container.textContent).toContain("PERMITTED-CODE");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });
  it("strictly validates presets and URL/date/source normalization without new credentials", () => {
    for (const search of [
      "?supplierId=0",
      "?supplierId=-1",
      "?supplierId=1e2",
      "?supplierId=01",
      "?supplierId=2.5",
      "?supplierId=1&supplierId=2",
      "?supplierId=99999999999999999999",
    ])
      expect(supplierPreset(search).invalid).toBe(true);
    expect(supplierPreset("?supplierId=723")).toEqual({
      id: 723,
      invalid: false,
    });
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "/relative",
      "https://user:pass@example.test",
      "https:example.test",
      "https://example.test/%0a",
      "https://example.test\\bad",
    ])
      expect(safeAccessUrl(url)).toBeNull();
    expect(safeAccessUrl("https://example.test/path")).toBe(
      "https://example.test/path"
    );
    expect(
      normalizeOffer({
        ...emptyOffer(),
        sourceType: "hotel_group",
        supplierName: "Hotel",
        sustainabilityRating: "",
        bookingCode: "",
      })
    ).toEqual(
      expect.objectContaining({
        supplierId: null,
        sustainabilityRating: null,
        bookingCode: null,
      })
    );
    expect(
      draftError({
        ...emptyOffer(723, "Supplier"),
        title: "Rate",
        bookingFrom: "2026-02-30",
      })
    ).toBe("Enter valid calendar dates.");
    expect(
      draftError({
        ...emptyOffer(723, "Supplier"),
        title: "Rate",
        bookingUntil: "2026-01-01",
        travelFrom: "2026-02-01",
      })
    ).toBeNull();
  });
});
