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
  prepare: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  attachment: vi.fn(),
  imagePreview: vi.fn(),
  preview: vi.fn(),
  communityCreate: vi.fn(),
  composerProps: null as any,
  followupOptions: {} as Record<string, any>,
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
// The real composer has its own mounted tests; assert this integration passes a NEW draft, never initialData.
vi.mock("@/pages/community/PostComposer", () => ({
  PostComposer: (props: any) => {
    state.composerProps = props;
    return React.createElement(
      "section",
      { "aria-label": "Community draft review" },
      "New community draft review: " + props.newDraft.title
    );
  },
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
          attachment: {
            query: (input: any, options?: any) =>
              input.preview === true
                ? state.imagePreview(input, options)
                : state.attachment(input),
          },
          communityPreview: { query: state.preview },
        },
        suppliers: {
          list: { query: state.supplierList },
          get: { query: state.supplierGet },
        },
      },
    }),
    supplierIncentives: {
      ...Object.fromEntries(
        [
          ["prepareDrafts", "prepare"],
          ["uploadAttachment", "upload"],
          ["removeAttachment", "remove"],
        ].map(([name, mock]) => [
          name,
          {
            useMutation: (options: any) => {
              state.followupOptions[name] = options;
              return { mutateAsync: (state as any)[mock], isPending: false };
            },
          },
        ])
      ),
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
  state.composerProps = null;
  state.followupOptions = {};
  state.prepare.mockResolvedValue({ drafts: [], warnings: [] });
  state.upload.mockResolvedValue({ revision: 5, offer: offer() });
  state.remove.mockResolvedValue({ revision: 5, offer: offer() });
  state.attachment.mockResolvedValue({
    fileName: "flyer.png",
    mimeType: "image/png",
    base64: "c3ludGhldGlj",
  });
  // These original-file lifecycle cases retain their independent explicit read
  // boundary; the real OfferImage may gracefully fall back if a preview is denied.
  state.imagePreview.mockRejectedValue(
    new Error("Preview unavailable in legacy fixture")
  );
  state.preview.mockResolvedValue({
    title: "Saved offer community preview",
    bodyHtml: "<p>Safe public summary</p>",
    category: "supplier_news_deals",
    supplierPostType: "deal",
  });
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
        expect(container.textContent).toContain("1 published offer");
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
        ...(index === 26
          ? { bookingFrom: "2026-12-28", offerType: "agent_rate" as const }
          : {}),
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
    expect(container.textContent).toContain("27 published offers");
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
    expect(container.querySelector("article")!.textContent).toContain(
      "Upcoming — starts 28 Dec 2026"
    );
    expect(container.querySelector("article")!.textContent).toContain(
      "Booking / registration has not yet started"
    );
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
    expect(container.textContent).toContain("Loading offers");
    await act(async () => pending.reject(new Error("private storage failure")));
    expect(container.textContent).toContain(
      "read error, not an empty catalogue"
    );
    expect(container.textContent).not.toContain(
      "No live or upcoming offers found"
    );
    expect(container.textContent).not.toContain("private storage failure");
    expect(state.list).toHaveBeenCalledTimes(1);
  });
  it("shows an actual empty published catalogue without creating records", async () => {
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList(
        [
          offer(1, { status: "draft" }),
          offer(2, { status: "archived", bookingFrom: "2027-01-01" }),
          offer(3, { bookingUntil: "2026-12-22" }),
        ],
        input,
        new Date("2026-12-23T12:00:00Z")
      )
    );
    await render(React.createElement(Incentives));
    expect(container.textContent).toContain("No live or upcoming offers found");
    expect(state.save).not.toHaveBeenCalled();
  });
  it("fetches selected detail only and presents standalone access with null-code help", async () => {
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
    expect(document.body.textContent).toContain("Standalone programme");
    expect(document.body.textContent).not.toMatch(
      /not directly contracted|non-contracted/i
    );
    expect(document.body.textContent).toContain(
      "No booking code is available to this account"
    );
    // Missing optional facts no longer render unknown-value filler.
    expect(
      document.querySelector('[role="dialog"]')!.textContent
    ).not.toContain("Sustainability rating");
    expect(
      document.querySelector('[role="dialog"]')!.textContent
    ).not.toContain("Not provided");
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
    // Approved compact row replaces the old title/status list, outside the two-column editor grid.
    const offerRow = document.querySelector(
      '[aria-label="Supplier incentives and agent rates"]'
    )!;
    expect(offerRow.textContent).toContain("1 offer");
    expect(offerRow.querySelector("ul")).toBeNull();
    expect(offerRow.closest(".supplier-editor-sections")).toBeNull();
    expect(
      offerRow.compareDocumentPosition(
        document.querySelector(".supplier-editor-sections")!
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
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

function attachment(
  index = 1,
  mimeType: "image/png" | "application/pdf" = "image/png"
) {
  return {
    id: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    fileName:
      mimeType === "application/pdf"
        ? `flyer-${index}.pdf`
        : `flyer-${index}.png`,
    mimeType,
    fileSize: 9,
    uploadedAt: "2026-12-23T12:00:00Z",
  };
}
async function editSaved() {
  await act(async () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
      .find(value => value.textContent?.startsWith("Edit offer"))!
      .click()
  );
}
async function chooseFiles(id: string, files: File[]) {
  const input = document.getElementById(id) as HTMLInputElement;
  expect(input).toBeTruthy();
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: files });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function stubFileReader() {
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:image/png;base64,c3ludGhldGlj";
      onload?: () => void;
      onerror?: () => void;
      readAsDataURL() {
        queueMicrotask(() => this.onload?.());
      }
    }
  );
}
async function openPreparation() {
  await click("Prepare from supplier material");
  const section = document.querySelector(
    '[aria-label="Prepare offers from supplier material"]'
  )!;
  await act(async () =>
    Array.from(section.querySelectorAll<HTMLButtonElement>("button"))
      .find(value => value.textContent === "Synthetic supplier")!
      .click()
  );
  await fill(
    "prepare-offer-text",
    "Synthetic supplier email with separately reviewable offers"
  );
}
function proposalResult() {
  return {
    drafts: [
      {
        offer: {
          ...emptyOffer(723, "Synthetic supplier"),
          title: "Customer gift card",
          offerType: "customer_promotion",
          details: "£100 per booking exceeding £5,000",
        },
        warnings: ["Missing terms hyperlink; review required"],
      },
      {
        offer: {
          ...emptyOffer(723, "Synthetic supplier"),
          title: "Weekly prize draw",
          details: "Chance to win £200",
        },
        warnings: ["Check eligibility"],
      },
      {
        offer: {
          ...emptyOffer(723, "Synthetic supplier"),
          title: "Extra Virgin £25",
          bookingCode: "FLYVS25",
        },
        warnings: ["Travel range is unclear"],
      },
      {
        offer: {
          ...emptyOffer(723, "Synthetic supplier"),
          title: "Ongoing CashCard",
          details: "Up to £3,000",
        },
        warnings: [],
      },
    ],
    warnings: ["Every proposal needs review"],
  };
}

describe("approved follow-up preparation UI", () => {
  it("requires explicit source and Prepare, shows four separate proposals and warnings, and Review opens only a local draft", async () => {
    state.prepare.mockResolvedValue(proposalResult());
    await render(React.createElement(AdminSupplierIncentives));
    expect(state.prepare).not.toHaveBeenCalled();
    await click("Prepare from supplier material");
    expect(button("Prepare drafts").disabled).toBe(true);
    const section = document.querySelector(
      '[aria-label="Prepare offers from supplier material"]'
    )!;
    await act(async () =>
      Array.from(section.querySelectorAll<HTMLButtonElement>("button"))
        .find(value => value.textContent === "Synthetic supplier")!
        .click()
    );
    await fill(
      "prepare-offer-text",
      "Four synthetic offers; do not save anything automatically"
    );
    expect(state.prepare).not.toHaveBeenCalled();
    await click("Prepare drafts");
    expect(state.prepare).toHaveBeenCalledWith({
      source: {
        supplierId: 723,
        supplierName: "Synthetic supplier",
        sourceType: "supplier",
      },
      text: "Four synthetic offers; do not save anything automatically",
      files: [],
    });
    expect(
      container.querySelectorAll(
        '[aria-label="Prepared offer proposals"] article'
      )
    ).toHaveLength(4);
    expect(container.textContent).toContain("Missing terms hyperlink");
    expect(container.textContent).toContain("Travel range is unclear");
    expect(container.textContent).toContain("Customer promotion");
    await click("Review proposal 1");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Customer gift card");
    expect(
      (document.getElementById("admin-offer-status") as HTMLSelectElement).value
    ).toBe("draft");
    expect(container.textContent).toContain("Edits are not saved implicitly");
    expect(state.save).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.communityCreate).not.toHaveBeenCalled();
    await click("Save draft");
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        offerId: null,
        offer: expect.objectContaining({
          offerType: "customer_promotion",
          status: "draft",
        }),
      })
    );
    expect(state.followupOptions.prepareDrafts.retry).toBe(false);
  });
  it("passes image and PDF source files only to explicit preparation, never saved-offer attachments", async () => {
    stubFileReader();
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    await chooseFiles("prepare-offer-files", [
      new File(["synthetic"], "source.png", { type: "image/png" }),
      new File(["synthetic"], "source.pdf", { type: "application/pdf" }),
    ]);
    expect(state.prepare).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
    await click("Prepare drafts");
    expect(state.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [
          expect.objectContaining({
            fileName: "source.png",
            mimeType: "image/png",
            base64: "c3ludGhldGlj",
          }),
          expect.objectContaining({
            fileName: "source.pdf",
            mimeType: "application/pdf",
          }),
        ],
      })
    );
    expect(state.save).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
  });
  it("rejects more than two, oversized, aggregate oversized and unsupported source files before mutation", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    const file = () =>
      new File(["synthetic"], "source.png", { type: "image/png" });
    await chooseFiles("prepare-offer-files", [file(), file(), file()]);
    expect(container.textContent).toContain("at most 2 files");
    const big = file();
    Object.defineProperty(big, "size", { value: 5 * 1024 * 1024 + 1 });
    await chooseFiles("prepare-offer-files", [big]);
    expect(container.textContent).toContain("at most 5 MiB");
    const large = file();
    Object.defineProperty(large, "size", { value: 5 * 1024 * 1024 });
    await chooseFiles("prepare-offer-files", [large, large]);
    expect(container.textContent).toContain("total at most 8 MiB");
    await chooseFiles("prepare-offer-files", [
      new File(["bad"], "source.svg", { type: "image/svg+xml" }),
    ]);
    expect(container.textContent).toContain(
      "JPEG, PNG, WebP or PDF files only"
    );
    expect(state.prepare).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
  });
  it("keeps existing proposals, source text and dirty editor when subsequent preparation fails, without retry", async () => {
    state.prepare
      .mockResolvedValueOnce(proposalResult())
      .mockRejectedValueOnce(new Error("model unavailable"));
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    await click("Prepare drafts");
    await click("Review proposal 1");
    await fill("admin-offer-title", "LOCAL REVIEW EDIT");
    await click("Prepare drafts");
    expect(container.textContent).toContain(
      "Draft preparation could not be completed"
    );
    expect(
      container.querySelectorAll(
        '[aria-label="Prepared offer proposals"] article'
      )
    ).toHaveLength(4);
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("LOCAL REVIEW EDIT");
    expect(
      (document.getElementById("prepare-offer-text") as HTMLTextAreaElement)
        .value
    ).toContain("Synthetic supplier email");
    expect(state.prepare).toHaveBeenCalledTimes(2);
    expect(state.save).not.toHaveBeenCalled();
  });
  it("fresh-admin mismatch and preparation double-click cannot submit extra work", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    state.fresh = human("admin", 808);
    await click("Prepare drafts");
    expect(state.prepare).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Nothing was submitted");
    state.fresh = state.user;
    const pending = deferred<any>();
    state.prepare.mockReturnValue(pending.promise);
    const prepare = button("Prepare drafts");
    await act(async () => {
      prepare.click();
      prepare.click();
    });
    expect(state.prepare).toHaveBeenCalledTimes(1);
    state.locked = true;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () => pending.resolve(proposalResult()));
    state.locked = false;
    await render(React.createElement(AdminSupplierIncentives));
    expect(container.textContent).not.toContain("4 proposals");
    expect(
      (document.getElementById("prepare-offer-text") as HTMLTextAreaElement)
        .value
    ).toContain("Synthetic supplier email");
    expect(state.save).not.toHaveBeenCalled();
  });
  it("drops a late preparation result after account change and gives readonly users no preparation capability", async () => {
    const pending = deferred<any>();
    state.prepare.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    await click("Prepare drafts");
    state.user = human("admin", 222);
    state.fresh = state.user;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () => pending.resolve(proposalResult()));
    expect(container.textContent).not.toContain("4 proposals");
    expect(document.getElementById("prepare-offer-text")).toBeNull();
    state.user = { ...human(), readOnly: true };
    await render(React.createElement(AdminSupplierIncentives));
    expect(container.textContent).not.toContain(
      "Prepare from supplier material"
    );
    expect(state.prepare).toHaveBeenCalledTimes(1);
  });
  it("supports standalone preparation with null supplier ID and keeps hotel-only agent rate guard", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await click("Prepare from supplier material");
    await select("prepare-offer-source", "hotel_group");
    await fill("prepare-offer-group", "Synthetic hotel");
    await fill("prepare-offer-text", "Agent stay rate");
    await click("Prepare drafts");
    expect(state.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          supplierId: null,
          supplierName: "Synthetic hotel",
          sourceType: "hotel_group",
        },
      })
    );
    await newHotel();
    expect(
      (
        document.querySelector(
          '#admin-offer-type option[value="customer_promotion"]'
        ) as HTMLOptionElement
      ).disabled
    ).toBe(true);
    expect(state.save).not.toHaveBeenCalled();
  });
});

describe("approved saved attachment management", () => {
  it("uploads only after explicit selection plus upload, preserves dirty text and adopts revision for subsequent save", async () => {
    stubFileReader();
    state.upload.mockResolvedValue({
      revision: 5,
      offer: offer(1, { attachments: [attachment()] }),
    });
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await fill("admin-offer-title", "UNSAVED TITLE");
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "flyer.png", { type: "image/png" }),
    ]);
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
    await click("Upload selected attachment");
    expect(state.upload).toHaveBeenCalledWith({
      offerId: offer().id,
      expectedRevision: 4,
      file: {
        fileName: "flyer.png",
        mimeType: "image/png",
        base64: "c3ludGhldGlj",
      },
    });
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("UNSAVED TITLE");
    expect(container.textContent).toContain("Draft revision 5");
    expect(state.save).not.toHaveBeenCalled();
    await click("Publish offer");
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 5,
        offer: expect.objectContaining({ title: "UNSAVED TITLE" }),
      })
    );
    expect(state.followupOptions.uploadAttachment.retry).toBe(false);
  });
  it("detaches only explicitly with revision, retains editor text, and never performs supplier mutations", async () => {
    const saved = offer(1, { attachments: [attachment()] });
    state.overview.mockResolvedValue({
      revision: 4,
      offers: [saved],
      history: [],
    });
    state.remove.mockResolvedValue({
      revision: 5,
      offer: offer(1, { attachments: [] }),
    });
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await fill("admin-offer-title", "LOCAL TITLE");
    const remove = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button")
    ).find(value => value.textContent?.startsWith("Remove attachment"))!;
    await act(async () => remove.click());
    expect(state.remove).toHaveBeenCalledWith({
      offerId: saved.id,
      attachmentId: attachment().id,
      expectedRevision: 4,
    });
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("LOCAL TITLE");
    expect(container.textContent).toContain("Saved offer attachments · 0 / 5");
    expect(state.save).not.toHaveBeenCalled();
    expect(state.followupOptions.removeAttachment.retry).toBe(false);
  });
  it("keeps selected upload and text after uncertain storage outcome and requires explicit reconciliation", async () => {
    stubFileReader();
    state.upload.mockRejectedValue(new Error("transport failed after storage"));
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await fill("admin-offer-title", "KEEP MY DRAFT");
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "retained.png", { type: "image/png" }),
    ]);
    await click("Upload selected attachment");
    expect(state.upload).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("outcome could not be confirmed");
    expect(container.textContent).toContain(
      "Selected for explicit upload: retained.png"
    );
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("KEEP MY DRAFT");
    expect(button("Upload selected attachment").disabled).toBe(true);
    expect(button("Publish offer").disabled).toBe(true);
    expect(state.save).not.toHaveBeenCalled();
  });
  it("retains local upload selection on CAS conflict, refresh only reads, reconcile adopts saved attachments", async () => {
    stubFileReader();
    state.upload.mockRejectedValue({ data: { code: "CONFLICT" } });
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "retained.png", { type: "image/png" }),
    ]);
    await click("Upload selected attachment");
    expect(container.textContent).toContain("catalogue changed");
    state.overview.mockResolvedValue({
      revision: 9,
      offers: [offer(1, { attachments: [attachment()] })],
      history: [],
    });
    await click("Refresh overview");
    await click("Keep draft & use current revision");
    expect(container.textContent).toContain("Draft revision 9");
    expect(container.textContent).toContain("Saved offer attachments · 1 / 5");
    expect(container.textContent).toContain(
      "Selected for explicit upload: retained.png"
    );
    expect(state.upload).toHaveBeenCalledTimes(1);
    expect(state.save).not.toHaveBeenCalled();
  });
  it("blocks upload capacity, invalid formats and archived writes", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await chooseFiles("saved-offer-file", [
      new File(["svg"], "unsafe.svg", { type: "image/svg+xml" }),
    ]);
    expect(container.textContent).toContain(
      "JPEG, PNG, WebP or PDF files only"
    );
    expect(button("Upload selected attachment").disabled).toBe(true);
    await click("Cancel editing");
    state.overview.mockResolvedValue({
      revision: 5,
      offers: [
        offer(1, {
          attachments: Array.from({ length: 5 }, (_, index) =>
            attachment(index + 1)
          ),
        }),
      ],
      history: [],
    });
    await click("Refresh overview");
    await editSaved();
    expect(
      (document.getElementById("saved-offer-file") as HTMLInputElement).disabled
    ).toBe(true);
    await click("Cancel editing");
    state.overview.mockResolvedValue({
      revision: 6,
      offers: [offer(1, { status: "archived", attachments: [attachment()] })],
      history: [],
    });
    await click("Refresh overview");
    await editSaved();
    expect(document.getElementById("saved-offer-file")).toBeNull();
    expect(container.textContent).toContain(
      "Archived offer attachments cannot be changed"
    );
    expect(button("Save offer").disabled).toBe(true);
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.remove).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("does not adopt a late attachment write after lock and keeps selected file uncertain", async () => {
    stubFileReader();
    const pending = deferred<any>();
    state.upload.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await fill("admin-offer-title", "LOCKED LOCAL");
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "selected.png", { type: "image/png" }),
    ]);
    await click("Upload selected attachment");
    state.locked = true;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () =>
      pending.resolve({
        revision: 5,
        offer: offer(1, { title: "LATE PRIVATE", attachments: [attachment()] }),
      })
    );
    state.locked = false;
    await render(React.createElement(AdminSupplierIncentives));
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("LOCKED LOCAL");
    expect(container.textContent).not.toContain("LATE PRIVATE");
    expect(container.textContent).toContain(
      "Selected for explicit upload: selected.png"
    );
    expect(button("Upload selected attachment").disabled).toBe(true);
  });
});

describe("private attachment read lifecycle", () => {
  async function openAttached(
    mimeType: "image/png" | "application/pdf" = "image/png"
  ) {
    const saved = offer(1, {
      attachments: [attachment(1, mimeType), attachment(2)],
    });
    state.get.mockResolvedValue(saved);
    await render(React.createElement(Incentives));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    return saved;
  }
  function openAttachment(index = 0) {
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>("button")
    ).filter(value => value.textContent?.startsWith("Open attachment"))[index];
  }
  it("reads only explicitly via authenticated query, previews images and revokes on selection, errors and close", async () => {
    const create = vi
      .fn()
      .mockReturnValueOnce("blob:private-one")
      .mockReturnValueOnce("blob:private-two");
    const revoke = vi.fn();
    vi.spyOn(URL, "createObjectURL").mockImplementation(create);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
    const saved = await openAttached();
    expect(state.attachment).not.toHaveBeenCalled();
    await act(async () => openAttachment().click());
    expect(state.attachment).toHaveBeenCalledWith({
      offerId: saved.id,
      attachmentId: attachment().id,
    });
    expect(
      document.querySelector('img[src="blob:private-one"]')
    ).not.toBeNull();
    state.attachment.mockRejectedValueOnce(new Error("private unavailable"));
    await act(async () => openAttachment(1).click());
    expect(revoke).toHaveBeenCalledWith("blob:private-one");
    expect(document.body.textContent).toContain(
      "Attachment could not be opened"
    );
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    await act(async () => openAttachment().click());
    await click("Close attachment");
    expect(revoke).toHaveBeenCalledWith("blob:private-two");
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("offers PDF open and download only after authenticated query", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:private-pdf");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    state.attachment.mockResolvedValue({
      fileName: "private.pdf",
      mimeType: "application/pdf",
      base64: "c3ludGhldGlj",
    });
    await openAttached("application/pdf");
    await act(async () => openAttachment().click());
    const link = document.querySelector<HTMLAnchorElement>(
      'a[href="blob:private-pdf"][target="_blank"]'
    )!;
    expect(link.textContent).toBe("Open PDF (new tab)");
    expect(link.rel).toBe("noopener noreferrer");
    expect(document.querySelector('a[download="private.pdf"]')).not.toBeNull();
    expect(document.querySelector("iframe")).toBeNull();
  });
  it("revokes visible private URLs immediately on lock and rejects late reads after account change", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:private-lock");
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    await openAttached();
    await act(async () => openAttachment().click());
    state.locked = true;
    await render(React.createElement(Incentives));
    expect(revoke).toHaveBeenCalledWith("blob:private-lock");
    expect(document.querySelector('img[src^="blob:"]')).toBeNull();
    state.locked = false;
    await render(React.createElement(Incentives));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    const pending = deferred<any>();
    state.attachment.mockReturnValue(pending.promise);
    await act(async () => openAttachment().click());
    state.user = human("agent", 909);
    await render(React.createElement(Incentives));
    await act(async () =>
      pending.resolve({
        fileName: "late.png",
        mimeType: "image/png",
        base64: "c3ludGhldGlj",
      })
    );
    expect(document.body.textContent).not.toContain("late.png");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });
  it("revokes on detail close and does not offer reads for hidden or empty stage metadata", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:private-unmount");
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    await openAttached();
    await act(async () => openAttachment().click());
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[data-slot="dialog-close"]')!
        .click()
    );
    expect(revoke).toHaveBeenCalledWith("blob:private-unmount");
    state.get.mockResolvedValue(offer(1, { attachments: [] }));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    expect(
      document.querySelector('[aria-label="Offer attachments"]')
    ).toBeNull();
    expect(state.attachment).toHaveBeenCalledTimes(1);
  });
});

describe("saved published community preview integration", () => {
  it("preflights same full admin, queries only saved ID and supplies newDraft without initialData or implicit mutations", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await fill("admin-offer-title", "UNSAVED PRIVATE TITLE");
    expect(state.preview).not.toHaveBeenCalled();
    await click("Share to community");
    expect(state.auth).toHaveBeenCalledTimes(1);
    expect(state.preview).toHaveBeenCalledWith({ id: offer().id });
    expect(state.composerProps.newDraft).toEqual({
      title: "Saved offer community preview",
      bodyHtml: "<p>Safe public summary</p>",
      category: "supplier_news_deals",
      supplierPostType: "deal",
    });
    expect(state.composerProps.initialData).toBeUndefined();
    expect(container.textContent).toContain(
      "Unsaved offer edits are not included or saved implicitly"
    );
    expect(state.save).not.toHaveBeenCalled();
    expect(state.communityCreate).not.toHaveBeenCalled();
    state.locked = true;
    await render(React.createElement(AdminSupplierIncentives));
    expect(
      document.querySelector('[aria-label="Community draft review"]')
    ).toBeNull();
  });
  it("does not share unsaved or saved draft offers even when local status is changed to published", async () => {
    state.overview.mockResolvedValue({
      revision: 4,
      offers: [offer(1, { status: "draft" })],
      history: [],
    });
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await select("admin-offer-status", "published");
    expect(container.textContent).not.toContain("Share to community");
    await click("Cancel editing");
    await newHotel();
    await select("admin-offer-status", "published");
    expect(container.textContent).not.toContain("Share to community");
    expect(state.preview).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
  });
  it("does not query on fresh-admin mismatch and treats read error as no post, without automatic retry", async () => {
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    state.fresh = human("admin", 808);
    await click("Share to community");
    expect(state.preview).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "No community draft or post was created"
    );
    state.fresh = state.user;
    state.preview.mockRejectedValue(new Error("unavailable"));
    await click("Share to community");
    expect(state.preview).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("No post was created");
    expect(state.composerProps).toBeNull();
    expect(state.communityCreate).not.toHaveBeenCalled();
  });
  it("locks doubleclick and rejects a late preview after actor change", async () => {
    const pending = deferred<any>();
    state.preview.mockReturnValue(pending.promise);
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    const share = button("Share to community");
    await act(async () => {
      share.click();
      share.click();
    });
    expect(state.preview).toHaveBeenCalledTimes(1);
    state.user = human("admin", 909);
    state.fresh = state.user;
    await render(React.createElement(AdminSupplierIncentives));
    await act(async () =>
      pending.resolve({
        title: "LATE OLD PREVIEW",
        bodyHtml: "<p>late</p>",
        category: "supplier_news_deals",
        supplierPostType: "deal",
      })
    );
    expect(container.textContent).not.toContain("LATE OLD PREVIEW");
    expect(state.composerProps).toBeNull();
    expect(state.communityCreate).not.toHaveBeenCalled();
  });
});

describe("validated current-offer deep links and promotion labels", () => {
  it("opens a UUID detail via the existing guarded query without waiting for list membership", async () => {
    window.history.replaceState({}, "", `/incentives?offerId=${offer().id}`);
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList([], input, new Date("2026-12-23T12:00:00Z"))
    );
    await render(React.createElement(Incentives));
    expect(state.get).toHaveBeenCalledWith({ id: offer().id });
    expect(document.body.textContent).toContain("Synthetic offer 1");
    expect(state.save).not.toHaveBeenCalled();
  });
  it.each(["not-a-uuid", `${offer().id}&offerId=${offer(2).id}`])(
    "rejects malformed or repeated offer IDs before query: %s",
    async id => {
      window.history.replaceState({}, "", `/incentives?offerId=${id}`);
      await render(React.createElement(Incentives));
      expect(container.textContent).toContain("offer link is invalid");
      expect(state.get).not.toHaveBeenCalled();
    }
  );
  it("shows upcoming timing and guarded access for a future published deep link", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const upcoming = offer(1, {
      bookingFrom: "2026-12-28",
      attachments: [attachment()],
    });
    window.history.replaceState({}, "", `/incentives?offerId=${upcoming.id}`);
    state.get.mockResolvedValue(upcoming);
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList([upcoming], input, new Date())
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:upcoming-private");
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    try {
      await render(React.createElement(Incentives));
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(state.get).toHaveBeenCalledWith({ id: upcoming.id });
      expect(container.querySelector("article")!.textContent).toContain(
        "Upcoming — starts 28 Dec 2026"
      );
      expect(dialog.textContent).toContain("Upcoming — starts 28 Dec 2026");
      expect(dialog.textContent).toContain(
        "Booking / registration has not yet started"
      );
      expect(dialog.textContent).not.toContain("Live booking window");
      expect(dialog.textContent).toContain(
        "No booking code is available to this account"
      );
      expect(state.attachment).not.toHaveBeenCalled();
      const open = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>("button")
      ).find(value => value.textContent?.startsWith("Open attachment"))!;
      await act(async () => open.click());
      expect(state.attachment).toHaveBeenCalledWith({
        offerId: upcoming.id,
        attachmentId: attachment().id,
      });
      expect(
        document.querySelector('img[src="blob:upcoming-private"]')
      ).not.toBeNull();
      state.locked = true;
      await render(React.createElement(Incentives));
      expect(revoke).toHaveBeenCalledWith("blob:upcoming-private");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(state.save).not.toHaveBeenCalled();
      expect(state.upload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(["expired", "unpublished", "unavailable"])(
    "shows guarded unavailable feedback for %s deep link",
    async () => {
      window.history.replaceState({}, "", `/incentives?offerId=${offer().id}`);
      state.get.mockRejectedValue({ data: { code: "NOT_FOUND" } });
      await render(React.createElement(Incentives));
      expect(document.body.textContent).toContain(
        "unavailable, expired or no longer published"
      );
      expect(document.body.textContent).not.toContain(
        "How to access / register / book"
      );
      expect(state.get).toHaveBeenCalledTimes(1);
      expect(state.save).not.toHaveBeenCalled();
    }
  );
  it("labels customer promotions separately and sends their explicit filter to the server", async () => {
    state.list.mockImplementation(async (input: any) =>
      buildSupplierIncentiveList(
        [
          offer(1, {
            offerType: "customer_promotion",
            title: "Customer gift card per booking",
          }),
        ],
        input,
        new Date("2026-12-23T12:00:00Z")
      )
    );
    await render(React.createElement(Incentives));
    expect(container.querySelector("article")!.textContent).toContain(
      "Customer promotion"
    );
    expect(container.querySelector("article")!.textContent).not.toContain(
      "Agent reward"
    );
    await select("offer-type", "customer_promotion");
    expect(state.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ offerType: "customer_promotion" })
    );
    expect(state.save).not.toHaveBeenCalled();
  });
});

describe("follow-up final outcome guards", () => {
  it("shows empty preparation with warnings distinctly and never invents or saves a proposal", async () => {
    state.prepare.mockResolvedValue({
      drafts: [],
      warnings: ["No verifiable offers found; review the original source"],
    });
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    await click("Prepare drafts");
    expect(container.textContent).toContain("0 proposals — review required");
    expect(container.textContent).toContain("No verifiable offers found");
    expect(
      container.querySelectorAll(
        '[aria-label="Prepared offer proposals"] article'
      )
    ).toHaveLength(0);
    expect(state.save).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
  });
  it("fails closed before upload if fresh authority differs and retains selected file", async () => {
    stubFileReader();
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "keep.png", { type: "image/png" }),
    ]);
    state.fresh = human("admin", 404);
    await click("Upload selected attachment");
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.save).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Nothing was submitted");
    expect(container.textContent).toContain(
      "Selected for explicit upload: keep.png"
    );
  });
  it("prevents attachment submission after unmount during fresh-admin preflight", async () => {
    stubFileReader();
    await render(React.createElement(AdminSupplierIncentives));
    await editSaved();
    await chooseFiles("saved-offer-file", [
      new File(["synthetic"], "keep.png", { type: "image/png" }),
    ]);
    const pending = deferred<any>();
    state.auth.mockReturnValue(pending.promise);
    await click("Upload selected attachment");
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => pending.resolve(human()));
    expect(state.upload).not.toHaveBeenCalled();
  });
  it("revokes failed image previews and rejects unsupported returned MIME without a blob URL", async () => {
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:image-error");
    state.get.mockResolvedValue(offer(1, { attachments: [attachment()] }));
    await render(React.createElement(Incentives));
    await act(async () =>
      container.querySelector<HTMLButtonElement>("article button")!.click()
    );
    const open = () =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
        value => value.textContent?.startsWith("Open attachment")
      )!;
    await act(async () => open().click());
    await act(async () =>
      document
        .querySelector('img[src="blob:image-error"]')!
        .dispatchEvent(new Event("error", { bubbles: true }))
    );
    expect(revoke).toHaveBeenCalledWith("blob:image-error");
    expect(document.body.textContent).toContain("Attachment preview failed");
    state.attachment.mockResolvedValue({
      fileName: "bad.svg",
      mimeType: "image/svg+xml",
      base64: "c3ludGhldGlj",
    });
    await act(async () => open().click());
    expect(create).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain(
      "Attachment could not be opened"
    );
  });
  it("filters saved customer promotions explicitly without changing catalogue or editor", async () => {
    state.overview.mockResolvedValue({
      revision: 4,
      offers: [
        offer(1),
        offer(2, {
          title: "Customer gift card",
          offerType: "customer_promotion",
        }),
      ],
      history: [],
    });
    await render(React.createElement(AdminSupplierIncentives));
    await select("admin-catalogue-type", "customer_promotion");
    const catalogue = document.querySelector(
      '[aria-label="Saved offer catalogue"]'
    )!;
    expect(catalogue.querySelectorAll("article")).toHaveLength(1);
    expect(catalogue.textContent).toContain("Customer promotion");
    expect(catalogue.textContent).not.toContain("Synthetic offer 1");
    expect(state.save).not.toHaveBeenCalled();
    expect(state.prepare).not.toHaveBeenCalled();
  });
});

// These exercise the actual admin workspace and controls, with transport mocked above.
describe("admin booking-date clarity", () => {
  const today = new Date("2026-12-23T12:00:00Z");
  const cases: {
    name: string;
    overrides: Partial<SupplierIncentive>;
    key: string;
    label: string;
  }[] = [
    {
      name: "unbounded published",
      overrides: {},
      key: "live",
      label: "Live booking window",
    },
    {
      name: "inclusive booking boundaries, regardless of future travel",
      overrides: {
        bookingFrom: "2026-12-23",
        bookingUntil: "2026-12-23",
        travelFrom: "2027-07-01",
      },
      key: "live",
      label: "Live booking window",
    },
    {
      name: "future published",
      overrides: { bookingFrom: "2026-12-28" },
      key: "scheduled",
      label: "Scheduled · starts 28 Dec 2026",
    },
    {
      name: "past published",
      overrides: { bookingUntil: "2026-12-22" },
      key: "expired",
      label: "Expired · ended 22 Dec 2026",
    },
    {
      name: "draft takes precedence over future booking dates",
      overrides: { status: "draft", bookingFrom: "2027-01-01" },
      key: "draft",
      label: "Draft",
    },
    {
      name: "archived takes precedence over current booking dates",
      overrides: { status: "archived" },
      key: "archived",
      label: "Archived",
    },
  ];
  it.each(cases)(
    "labels and filters $name without any writes",
    async testCase => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(today);
      try {
        state.overview.mockResolvedValue({
          revision: 4,
          offers: [offer(1, testCase.overrides)],
          history: [],
        });
        await render(React.createElement(AdminSupplierIncentives));
        const catalogue = container.querySelector(
          '[aria-label="Saved offer catalogue"]'
        )!;
        expect(catalogue.querySelector("article")!.textContent).toContain(
          testCase.label
        );
        const count = Array.from(catalogue.querySelectorAll("dl > div")).find(
          row =>
            row.querySelector("dt")!.textContent ===
            (testCase.key === "live"
              ? "Live booking window"
              : testCase.key[0].toUpperCase() + testCase.key.slice(1))
        )!;
        expect(count.querySelector("dd")!.textContent).toBe("1");
        await select("admin-catalogue-status", testCase.key);
        expect(catalogue.querySelectorAll("article")).toHaveLength(1);
        await select(
          "admin-catalogue-status",
          testCase.key === "draft" ? "live" : "draft"
        );
        expect(catalogue.querySelectorAll("article")).toHaveLength(0);
        expect(catalogue.textContent).toContain(
          "Booking dates and supplier access still apply."
        );
        expect(state.save).not.toHaveBeenCalled();
        expect(state.archive).not.toHaveBeenCalled();
        expect(state.upload).not.toHaveBeenCalled();
        expect(state.prepare).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    }
  );
  it("explains six published versus three live with three distinct future start dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(today);
    try {
      state.overview.mockResolvedValue({
        revision: 4,
        offers: [
          offer(1),
          offer(2),
          offer(3),
          offer(4, { bookingFrom: "2026-12-28" }),
          offer(5, { bookingFrom: "2027-01-01" }),
          offer(6, { bookingFrom: "2027-01-04" }),
        ],
        history: [],
      });
      await render(React.createElement(AdminSupplierIncentives));
      const catalogue = container.querySelector(
        '[aria-label="Saved offer catalogue"]'
      )!;
      expect(catalogue.textContent).toContain(
        "6 published · 3 in a live booking window · 3 scheduled for later"
      );
      expect(catalogue.textContent).toContain("starts 28 Dec 2026");
      expect(catalogue.textContent).toContain("starts 1 Jan 2027");
      expect(catalogue.textContent).toContain("starts 4 Jan 2027");
      await select("admin-catalogue-status", "scheduled");
      expect(catalogue.querySelectorAll("article")).toHaveLength(3);
      await select("admin-catalogue-status", "live");
      expect(catalogue.querySelectorAll("article")).toHaveLength(3);
      expect(state.list).not.toHaveBeenCalled();
      expect(state.save).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses the London date, not the UTC date, at a summer-day boundary", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-01T23:30:00Z"));
    try {
      state.overview.mockResolvedValue({
        revision: 4,
        offers: [
          offer(1, { bookingFrom: "2026-07-02", bookingUntil: "2026-07-02" }),
        ],
        history: [],
      });
      await render(React.createElement(AdminSupplierIncentives));
      const catalogue = container.querySelector(
        '[aria-label="Saved offer catalogue"]'
      )!;
      expect(catalogue.textContent).toContain("2026-07-02 (Europe/London)");
      expect(catalogue.querySelector("article")!.textContent).toContain(
        "Live booking window"
      );
      expect(catalogue.querySelector("article")!.textContent).not.toContain(
        "Scheduled"
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([
    {
      status: "published",
      bookingFrom: "2026-12-28",
      bookingUntil: null,
      notice:
        "Scheduled · starts 28 Dec 2026; visible to eligible agents as Upcoming, but booking / registration has not yet started",
    },
    {
      status: "published",
      bookingFrom: null,
      bookingUntil: "2026-12-22",
      notice: "Expired · ended 22 Dec 2026; outside the current booking window",
    },
    {
      status: "published",
      bookingFrom: null,
      bookingUntil: null,
      notice:
        "Live booking window; agent visibility still depends on current supplier availability and account access",
    },
    {
      status: "draft",
      bookingFrom: null,
      bookingUntil: null,
      notice: "Offer saved as Draft; private to administrators",
    },
  ])(
    "reports the actual saved $status booking result: $notice",
    async testCase => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(today);
      try {
        state.overview.mockResolvedValue({
          revision: 4,
          offers: [
            offer(1, {
              status: testCase.status as SupplierIncentive["status"],
              bookingFrom: testCase.bookingFrom,
              bookingUntil: testCase.bookingUntil,
            }),
          ],
          history: [],
        });
        await render(React.createElement(AdminSupplierIncentives));
        await editSaved();
        expect(state.save).not.toHaveBeenCalled();
        await click(
          testCase.status === "published" ? "Publish offer" : "Save draft"
        );
        const editor = container.querySelector('[aria-label="Offer editor"]')!;
        expect(editor.textContent).toContain(testCase.notice);
        expect(state.save).toHaveBeenCalledTimes(1);
        expect(state.save).toHaveBeenCalledWith(
          expect.objectContaining({ offerId: offer().id, expectedRevision: 4 })
        );
      } finally {
        vi.useRealTimers();
      }
    }
  );
});

describe("stable deliberate offer review workspace", () => {
  it("keeps source inputs, files, proposals and dirty editor mounted across back/continue navigation", async () => {
    state.prepare.mockResolvedValue(proposalResult());
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    const source = document.getElementById(
      "prepare-offer-text"
    ) as HTMLTextAreaElement;
    await click("Prepare drafts");
    // Add a local source file after preparation; opening review must not reset the input.
    const file = new File(["synthetic"], "retained-source.png", {
      type: "image/png",
    });
    await chooseFiles("prepare-offer-files", [file]);
    const sourceFileInput = document.getElementById(
      "prepare-offer-files"
    ) as HTMLInputElement;
    const proposals = container.querySelector(
      '[aria-label="Prepared offer proposals"]'
    )!;
    await click("Review proposal 1");
    const workspace = container.querySelector(
      '[aria-label="Offer workspace"]'
    )!;
    const editor = container.querySelector(
      '[aria-label="Offer editor"]'
    ) as HTMLElement;
    const catalogue = container.querySelector(
      '[aria-label="Saved offer catalogue"]'
    )!;
    expect(
      workspace.compareDocumentPosition(catalogue) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(catalogue.querySelector("details")!.open).toBe(false);
    expect(source.closest("[hidden]")).not.toBeNull();
    await fill("admin-offer-title", "LOCAL REVIEW RETAINED");
    vi.mocked(window.confirm).mockReturnValue(false);
    await click("Back to prepared proposals");
    expect(editor.hidden).toBe(true);
    expect(document.getElementById("prepare-offer-text")).toBe(source);
    expect(source.value).toContain("Synthetic supplier email");
    expect(document.getElementById("prepare-offer-files")).toBe(
      sourceFileInput
    );
    expect(sourceFileInput.files![0]).toBe(file);
    expect(
      container.querySelector('[aria-label="Prepared offer proposals"]')
    ).toBe(proposals);
    expect(proposals.querySelectorAll("article")).toHaveLength(4);
    expect(window.confirm).not.toHaveBeenCalled();
    await click("Continue reviewing offer");
    expect(editor.hidden).toBe(false);
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("LOCAL REVIEW RETAINED");
    await click("Return to saved list");
    expect(container.querySelector('[aria-label="Offer editor"]')).toBe(editor);
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Discard unsaved offer changes")
    );
    expect(state.save).not.toHaveBeenCalled();
    expect(state.upload).not.toHaveBeenCalled();
    expect(state.preview).not.toHaveBeenCalled();
  });
  it("guards new versus edit replacement and saves each next proposal explicitly as a new offer", async () => {
    state.prepare.mockResolvedValue(proposalResult());
    await render(React.createElement(AdminSupplierIncentives));
    await openPreparation();
    await click("Prepare drafts");
    await click("Review proposal 1");
    vi.mocked(window.confirm).mockReturnValue(false);
    await click("Review next proposal");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Customer gift card");
    await editSaved();
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Customer gift card");
    expect(state.save).not.toHaveBeenCalled();
    await click("Save draft");
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({ offerId: null })
    );
    // Saving keeps proposal context, but moving to the next one never updates the saved first ID.
    await click("Review next proposal");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("Weekly prize draw");
    await click("Save draft");
    expect(state.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        offerId: null,
        offer: expect.objectContaining({ title: "Weekly prize draw" }),
      })
    );
    expect(state.save).toHaveBeenCalledTimes(2);
    await fill("admin-offer-title", "DIRTY SAVED OFFER EDIT");
    await click("Create offer");
    expect(
      (document.getElementById("admin-offer-title") as HTMLInputElement).value
    ).toBe("DIRTY SAVED OFFER EDIT");
    await click("Return to saved list");
    expect(document.getElementById("admin-offer-title")).not.toBeNull();
    vi.mocked(window.confirm).mockReturnValue(true);
    await click("Return to saved list");
    expect(document.getElementById("admin-offer-title")).toBeNull();
    expect(
      container
        .querySelector('[aria-label="Saved offer catalogue"] details')!
        .getAttribute("open")
    ).not.toBeNull();
    expect(
      container.querySelectorAll(
        '[aria-label="Prepared offer proposals"] article'
      )
    ).toHaveLength(4);
    expect(state.save).toHaveBeenCalledTimes(2);
  });
  it("focuses one workspace only on explicit navigation, never preparation, save or overview completion", async () => {
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const preparing = deferred<any>();
    state.prepare.mockReturnValue(preparing.promise);
    await render(React.createElement(AdminSupplierIncentives));
    const workspace = container.querySelector(
      '[aria-label="Offer workspace"]'
    ) as HTMLElement;
    expect(scroll).not.toHaveBeenCalled();
    await openPreparation();
    await click("Prepare drafts");
    await act(async () => preparing.resolve(proposalResult()));
    expect(scroll).not.toHaveBeenCalled();
    await click("Review proposal 1");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.instances[0]).toBe(workspace);
    expect(document.activeElement).toBe(workspace);
    const title = document.getElementById(
      "admin-offer-title"
    ) as HTMLInputElement;
    title.focus();
    const saving = deferred<any>();
    const refreshed = deferred<any>();
    state.save.mockReturnValue(saving.promise);
    state.overview.mockReturnValue(refreshed.promise);
    await click("Save draft");
    await act(async () =>
      saving.resolve({
        revision: 5,
        offer: offer(2, {
          ...proposalResult().drafts[0].offer,
          status: "draft",
        }),
      })
    );
    expect(container.querySelector('[aria-label="Offer workspace"]')).toBe(
      workspace
    );
    expect(document.getElementById("admin-offer-title")).toBe(title);
    expect(scroll).toHaveBeenCalledTimes(1);
    await act(async () =>
      refreshed.resolve({ revision: 5, offers: [offer()], history: [] })
    );
    expect(document.getElementById("admin-offer-title")).toBe(title);
    expect(document.activeElement).toBe(title);
    expect(scroll).toHaveBeenCalledTimes(1);
    await click("Back to prepared proposals");
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(scroll.mock.instances[1]).toBe(workspace);
    expect(document.activeElement).toBe(workspace);
    expect(state.save).toHaveBeenCalledTimes(1);
  });
});
