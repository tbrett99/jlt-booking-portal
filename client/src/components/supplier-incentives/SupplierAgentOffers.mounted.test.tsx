// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Keep all UI, offer hooks and authority contexts real. Replace only the external
// authentication boundary and tRPC transport; no server, provider, DB or storage.
const remote = vi.hoisted(() => ({
  user: null as any,
  authLoading: false,
  authError: null as Error | null,
  supplierLoading: false,
  suppliers: [] as any[],
  supplierReads: [] as Array<{ path: string; input: any; enabled: boolean }>,
  list: vi.fn(),
  get: vi.fn(),
  imagePreview: vi.fn(),
  attachment: vi.fn(),
  auth: vi.fn(),
  cached: vi.fn(),
  forbidden: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: remote.user,
    loading: remote.authLoading,
    error: remote.authError,
  }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const path = parts.join(".");
        if (key === "useUtils")
          return () => ({
            client: {
              auth: { me: { query: remote.auth } },
              supplierIncentives: {
                list: { query: remote.list },
                get: { query: remote.get },
                attachment: {
                  query: (input: any, options?: any) =>
                    input.preview === true
                      ? remote.imagePreview(input, options)
                      : remote.attachment(input),
                },
                adminOverview: { query: remote.forbidden },
              },
            },
            supplierIncentives: { list: { getData: remote.cached } },
          });
        if (key === "useQuery")
          return (input: any, options: any = {}) => {
            remote.supplierReads.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            let data: any;
            switch (path) {
              case "suppliers.list":
                data = {
                  suppliers: remote.suppliers,
                  total: remote.suppliers.length,
                  totalPages: 1,
                  agentStage: 1,
                };
                break;
              case "suppliers.get":
                data = remote.supplierLoading
                  ? undefined
                  : remote.suppliers.find(item => item.id === input.id);
                break;
              case "suppliers.travelTypes":
              case "suppliers.locations":
              case "suppliers.preferredPartners":
              case "suppliers.getMyLoginRequests":
              case "suppliers.listAttachments":
                data = [];
                break;
              case "suppliers.aiSearch":
                if (options.enabled !== false) remote.forbidden();
                data = undefined;
                break;
              default:
                throw new Error(`Unexpected hook/cache read: ${path}`);
            }
            return {
              data,
              isLoading: path === "suppliers.get" && remote.supplierLoading,
              isFetching: false,
              error: null,
              refetch: remote.forbidden,
            };
          };
        if (key === "useMutation")
          return () => ({
            mutate: remote.forbidden,
            mutateAsync: remote.forbidden,
            isPending: false,
          });
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});

import SupplierDirectory from "@/pages/SupplierDirectory";
import Incentives from "@/pages/Incentives";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { BusinessStaffPortalProvider } from "@/pages/business/BusinessStaffPortalLayout";
import { DEFAULT_BUSINESS_STAFF_PERMISSIONS } from "@shared/business-staff";
import {
  buildSupplierIncentiveList,
  type SupplierIncentive,
} from "@shared/supplier-incentives";
import { emptyOffer } from "./model";
import { SupplierAgentOffers } from "./SupplierAgentOffers";

const AS_OF = new Date("2026-12-23T12:00:00Z");
const FIRST_ID = 410;
const SELECTED_ID = 920;
function human(id = 81) {
  return {
    id,
    openId: `fixture-agent-${id}`,
    role: "agent",
    isActive: true,
    portalStatus: "active",
    readOnly: false,
    mustChangePassword: false,
  };
}
function supplier(id: number, name: string) {
  return {
    id,
    name,
    description: "Existing supplier overview remains visible",
    categories: "Tour operators",
    locations: "USA",
    credentialStage: 2,
    loginUsername: "DIRECTORY-PRIVATE-USERNAME",
    loginPassword: "DIRECTORY-PRIVATE-PASSWORD",
    isActive: 1,
  };
}
function offer(
  index = 1,
  overrides: Partial<SupplierIncentive> = {}
): SupplierIncentive {
  return {
    ...emptyOffer(SELECTED_ID, "USAirtours Fixture"),
    id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    title: `USAirtours current offer ${index}`,
    status: "published",
    details: "DETAIL-ONLY-PRIVATE-TEXT",
    eligibility: "Check full eligibility",
    accessInstructions: "ACCESS-ONLY-PRIVATE-TEXT",
    bookingCode: "PRIVATE-BOOKING-CODE",
    contactName: "PRIVATE-OFFER-CONTACT",
    contactEmail: "private@fixture.example.test",
    accessUrl: "https://private.fixture.example.test/access",
    bookingFrom: "2026-12-01",
    bookingUntil: "2026-12-31",
    createdAt: "2026-12-01T12:00:00Z",
    updatedAt: "2026-12-01T12:00:00Z",
    attachments: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        fileName: "PRIVATE-OFFER-FILE.pdf",
        mimeType: "application/pdf",
        fileSize: 123,
        uploadedAt: "2026-12-01T12:00:00Z",
      },
    ],
    ...overrides,
  };
}
function listOf(offers: SupplierIncentive[], input: any = {}) {
  return buildSupplierIncentiveList(offers, input, AS_OF);
}
function deferred<T>() {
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
const text = () => document.body.textContent ?? "";
const preview = () =>
  document.querySelector<HTMLElement>(
    '[aria-label^="Offers & incentives for "]'
  )!;
function button(label: string, scope: ParentNode = document) {
  const node = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === label);
  expect(node, `Expected real button: ${label}`).toBeTruthy();
  return node!;
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
}
async function selectTab(label: string) {
  const tab = button(label);
  expect(tab.getAttribute("role")).toBe("tab");
  await act(async () => {
    tab.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
    tab.click();
  });
  expect(tab.getAttribute("aria-selected")).toBe("true");
}
async function choose(value: string) {
  const select = document.getElementById("offer-supplier") as HTMLSelectElement;
  expect(select).toBeTruthy();
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function render(element: React.ReactNode, locked = false, staff?: any) {
  const child = (
    <PortalSessionContext.Provider
      value={{ locked, retainedUser: remote.user }}
    >
      {element}
    </PortalSessionContext.Provider>
  );
  await act(async () =>
    root.render(
      staff === undefined ? (
        child
      ) : (
        <BusinessStaffPortalProvider authority={staff}>
          {child}
        </BusinessStaffPortalProvider>
      )
    )
  );
}
async function openSupplier(name = "USAirtours Fixture") {
  const heading = Array.from(host.querySelectorAll("h3")).find(
    item => item.textContent === name
  );
  expect(heading).toBeTruthy();
  await click(heading!.closest("button")!);
}
function expectNoPreviewSecrets() {
  for (const secret of [
    "PRIVATE-BOOKING-CODE",
    "PRIVATE-OFFER-CONTACT",
    "private@fixture.example.test",
    "PRIVATE-OFFER-FILE.pdf",
    "DETAIL-ONLY-PRIVATE-TEXT",
    "ACCESS-ONLY-PRIVATE-TEXT",
    "DIRECTORY-PRIVATE-USERNAME",
    "DIRECTORY-PRIVATE-PASSWORD",
  ])
    expect(preview().textContent).not.toContain(secret);
  expect(
    preview().querySelector(
      'a[href^="mailto:"], a[href^="https:"], a[download]'
    )
  ).toBeNull();
}
beforeEach(() => {
  vi.clearAllMocks();
  remote.list.mockReset();
  remote.get.mockReset();
  remote.imagePreview.mockReset();
  remote.attachment.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", remote.forbidden);
  remote.user = human();
  remote.authLoading = false;
  remote.authError = null;
  remote.supplierLoading = false;
  remote.supplierReads = [];
  remote.suppliers = [
    supplier(FIRST_ID, "First Fixture Supplier"),
    supplier(SELECTED_ID, "USAirtours Fixture"),
  ];
  remote.cached.mockReturnValue(
    listOf([offer(99, { title: "CROSS-ACTOR-CACHED-OFFER" })])
  );
  remote.list.mockImplementation(async input => listOf([offer()], input));
  remote.get.mockResolvedValue(offer());
  remote.auth.mockImplementation(async () => remote.user);
  remote.imagePreview.mockRejectedValue(new Error("Preview unavailable in legacy fixture"));
  remote.attachment.mockImplementation(remote.forbidden);
  window.history.replaceState({}, "", "/suppliers");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState({}, "", "/");
  expect(remote.forbidden).not.toHaveBeenCalled();
  expect(remote.cached).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("actual selected supplier detail current offers", () => {
  it("resets only mobile supplier-dialog translation while preserving desktop centering and current offers", async () => {
    await render(<SupplierDirectory />);
    await openSupplier();
    const modal = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(modal.classList.contains("max-sm:translate-x-0")).toBe(true);
    expect(modal.classList.contains("max-sm:translate-y-0")).toBe(true);
    expect(modal.classList.contains("translate-x-0")).toBe(false);
    expect(modal.classList.contains("translate-y-0")).toBe(false);
    expect(modal.className).toContain("translate-x-[-50%]");
    expect(modal.className).toContain("translate-y-[-50%]");
    expect(remote.list).not.toHaveBeenCalled();
    expect(preview()).toBeNull();
    await selectTab("Offers & incentives");
    expect(preview().textContent).toContain("USAirtours current offer 1");
    expect(remote.list).toHaveBeenCalledWith({
      supplierId: SELECTED_ID,
      page: 1,
      pageSize: 12,
    });
  });

  it("does not query any directory card or query before the selected supplier has been fetched", async () => {
    await render(<SupplierDirectory />);
    expect(remote.list).not.toHaveBeenCalled();
    remote.supplierLoading = true;
    await openSupplier();
    expect(remote.list).not.toHaveBeenCalled();
    expect(preview()).toBeNull();
    remote.supplierLoading = false;
    await render(<SupplierDirectory />);
    expect(remote.list).not.toHaveBeenCalled();
    expect(preview()).toBeNull();
    expect(
      document.querySelector('[role="tabpanel"][data-state="active"]')
        ?.textContent
    ).toContain("Existing supplier overview");
    await selectTab("Offers & incentives");
    expect(remote.list).toHaveBeenCalledTimes(1);
    expect(remote.list).toHaveBeenCalledWith({
      supplierId: SELECTED_ID,
      page: 1,
      pageSize: 12,
    });
    expect(preview().textContent).toContain("USAirtours current offer 1");
    expect(
      preview().closest('[role="tabpanel"]')?.getAttribute("data-state")
    ).toBe("active");
    expect(
      preview().closest('[role="tabpanel"]')?.getAttribute("data-state")
    ).toBe("active");
    expect(
      remote.supplierReads.filter(item => item.path === "suppliers.get").at(-1)
        ?.input
    ).toEqual({ id: SELECTED_ID });
    expectNoPreviewSecrets();
  });

  it("shows matching actual titles, types, booking dates and authoritative detail/all-supplier links", async () => {
    const offers = [
      offer(1),
      offer(2, { offerType: "agent_rate" }),
      offer(3, { offerType: "customer_promotion" }),
      offer(4),
      offer(5, {
        supplierId: FIRST_ID,
        supplierName: "First Fixture Supplier",
        title: "Other supplier benefit",
      }),
      offer(6, {
        bookingFrom: "2026-12-28",
        title: "Scheduled future benefit",
      }),
      offer(7, { status: "draft", title: "Unpublished draft benefit" }),
      offer(8, { bookingUntil: "2026-12-22", title: "Expired benefit" }),
    ];
    remote.list.mockImplementation(async input => listOf(offers, input));
    await render(<SupplierDirectory />);
    await openSupplier();
    await selectTab("Offers & incentives");
    const section = preview();
    for (const label of [
      "Incentive",
      "Agent rate",
      "Customer promotion",
      "1 Dec 2026",
      "31 Dec 2026",
      "5 published offers",
      "Upcoming — starts 28 Dec 2026",
      "Booking / registration has not yet started",
      "Live booking window",
      "Scheduled future benefit",
      "USAirtours current offer 4",
    ])
      expect(section.textContent).toContain(label);
    for (const hidden of [
      "Other supplier benefit",
      "Unpublished draft benefit",
      "Expired benefit",
    ])
      expect(section.textContent).not.toContain(hidden);
    expect(section.textContent).not.toContain("Showing the first");
    for (const item of [offers[0], offers[1], offers[2], offers[3], offers[5]])
      expect(
        section.querySelector(`a[href="/incentives?offerId=${item.id}"]`)
          ?.textContent
      ).toContain(item.title);
    expect(
      section.querySelector(`a[href="/incentives?supplierId=${SELECTED_ID}"]`)
        ?.textContent
    ).toContain("View all offers for USAirtours Fixture");
    expectNoPreviewSecrets();
    await click(button("Close", document.querySelector('[role="dialog"]')!));
    expect(preview()).toBeNull();
    await openSupplier("First Fixture Supplier");
    expect(preview()).toBeNull();
    await selectTab("Offers & incentives");
    expect(remote.list).toHaveBeenLastCalledWith({
      supplierId: FIRST_ID,
      page: 1,
      pageSize: 12,
    });
    expect(preview().textContent).toContain("Other supplier benefit");
    expect(preview().textContent).not.toContain("USAirtours current offer");
  });

  it("reads only while the actual offers tab is selected and rejects a response after leaving it", async () => {
    const pending = deferred<any>();
    remote.list.mockReturnValueOnce(pending.promise);
    await render(<SupplierDirectory />);
    await openSupplier();
    for (const label of [
      "Booking & access",
      "Contacts",
      "Training & resources",
      "Overview",
    ]) {
      await selectTab(label);
      expect(remote.list).not.toHaveBeenCalled();
      expect(preview()).toBeNull();
    }
    await selectTab("Offers & incentives");
    expect(remote.list).toHaveBeenCalledTimes(1);
    await selectTab("Overview");
    await act(async () =>
      pending.resolve(listOf([offer(1, { title: "LATE-UNSELECTED-OFFER" })]))
    );
    expect(preview()).toBeNull();
    expect(text()).not.toContain("LATE-UNSELECTED-OFFER");
    expect(text()).toContain("Existing supplier overview");
    remote.list.mockImplementation(async input =>
      listOf([offer(2, { bookingFrom: "2026-12-28" })], input)
    );
    await selectTab("Offers & incentives");
    expect(remote.list).toHaveBeenCalledTimes(2);
    expect(preview().textContent).toContain("Upcoming — starts 28 Dec 2026");
    expectNoPreviewSecrets();
  });

  it("paginates every matching live and upcoming supplier offer in twelve-item pages", async () => {
    const matching = Array.from({ length: 27 }, (_, index) =>
      offer(index + 1, {
        title: `Matching benefit ${String(index + 1).padStart(2, "0")}`,
        ...(index >= 24 ? { bookingFrom: "2026-12-28" } : {}),
      })
    );
    const catalogue = [
      ...matching,
      offer(28, { supplierId: FIRST_ID, title: "Other supplier only" }),
      offer(29, { status: "draft", title: "Draft private" }),
      offer(30, { status: "archived", title: "Archived private" }),
      offer(31, { bookingUntil: "2026-12-22", title: "Expired private" }),
    ];
    remote.list.mockImplementation(async input => listOf(catalogue, input));
    await render(<SupplierDirectory />);
    await openSupplier();
    await selectTab("Offers & incentives");
    const seen = new Set<string>();
    for (let page = 1; page <= 3; page++) {
      expect(preview().textContent).toContain("27 published offers");
      expect(preview().textContent).toContain(`Page ${page} of 3`);
      expect(preview().querySelectorAll("li")).toHaveLength(
        page === 3 ? 3 : 12
      );
      for (const card of Array.from(preview().querySelectorAll("li"))) {
        const link = card.querySelector<HTMLAnchorElement>(
          'a[href^="/incentives?offerId="]'
        )!;
        seen.add(link.getAttribute("href")!);
      }
      for (const hidden of [
        "Other supplier only",
        "Draft private",
        "Archived private",
        "Expired private",
      ])
        expect(preview().textContent).not.toContain(hidden);
      expectNoPreviewSecrets();
      if (page < 3) await click(button("Next offers", preview()));
    }
    expect(seen.size).toBe(27);
    expect(button("Next offers", preview()).disabled).toBe(true);
    expect(preview().textContent).toContain("Upcoming — starts 28 Dec 2026");
    await click(button("Previous offers", preview()));
    expect(remote.list).toHaveBeenLastCalledWith({
      supplierId: SELECTED_ID,
      page: 2,
      pageSize: 12,
    });
    await selectTab("Overview");
    await selectTab("Offers & incentives");
    expect(preview().textContent).toContain("Page 1 of 3");
    expect(button("Previous offers", preview()).disabled).toBe(true);
  });

  it("distinguishes loading, failure with explicit retry, and successful empty results", async () => {
    const pending = deferred<any>();
    remote.list
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error("private backend failure"));
    await render(
      <SupplierAgentOffers
        supplierId={SELECTED_ID}
        supplierName="USAirtours Fixture"
      />
    );
    expect(preview().getAttribute("aria-busy")).toBe("true");
    expect(preview().textContent).toContain("Loading this supplier’s offers");
    expect(preview().textContent).not.toContain("No live or upcoming offers");
    await act(async () => pending.reject(new Error("private backend failure")));
    expect(preview().querySelector('[role="alert"]')?.textContent).toContain(
      "read error"
    );
    expect(preview().textContent).not.toContain("private backend failure");
    expect(preview().textContent).not.toContain("No live or upcoming offers");
    expect(remote.list).toHaveBeenCalledTimes(1);
    await click(button("Retry supplier offers"));
    expect(remote.list).toHaveBeenCalledTimes(2);
    remote.list.mockResolvedValueOnce(listOf([]));
    await click(button("Retry supplier offers"));
    expect(preview().querySelector('[role="alert"]')).toBeNull();
    expect(preview().textContent).toContain(
      "No live or upcoming offers for this supplier"
    );
    expect(preview().getAttribute("aria-busy")).toBe("false");
  });

  it("handles unavailable legacy offer transport as a contained read failure, preserving the actual supplier detail", async () => {
    remote.list.mockImplementation(() => {
      throw new Error("No offer query transport in legacy fixture");
    });
    await render(<SupplierDirectory />);
    await openSupplier();
    expect(text()).toContain("Existing supplier overview");
    await selectTab("Offers & incentives");
    expect(preview().querySelector('[role="alert"]')?.textContent).toContain(
      "could not be loaded"
    );
    expect(document.querySelectorAll('[role="tab"]')).toHaveLength(5);
    await selectTab("Overview");
    expect(text()).toContain("Existing supplier overview");
    expect(preview()).toBeNull();
  });

  it("rejects a late selected-supplier response and never shows a cross-supplier previous result", async () => {
    const pending = deferred<any>();
    remote.list.mockReturnValueOnce(pending.promise);
    await render(
      <SupplierAgentOffers
        supplierId={SELECTED_ID}
        supplierName="USAirtours Fixture"
      />
    );
    remote.list.mockResolvedValueOnce(
      listOf([offer(2, { supplierId: FIRST_ID, title: "First supplier only" })])
    );
    await render(
      <SupplierAgentOffers
        supplierId={FIRST_ID}
        supplierName="First Fixture Supplier"
      />
    );
    expect(preview().textContent).toContain("First supplier only");
    await act(async () => pending.resolve(listOf([offer()])));
    expect(preview().textContent).not.toContain("USAirtours current offer");
    expect(preview().textContent).toContain("First supplier only");
  });

  it("hides results immediately on actor change and lock, rejects late actor responses and never consumes cached data", async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    remote.list
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const component = (
      <SupplierAgentOffers
        supplierId={SELECTED_ID}
        supplierName="USAirtours Fixture"
      />
    );
    await render(component);
    remote.user = human(82);
    await render(component);
    await act(async () =>
      first.resolve(listOf([offer(1, { title: "OLD-ACTOR-OFFER" })]))
    );
    expect(text()).not.toContain("OLD-ACTOR-OFFER");
    expect(text()).not.toContain("CROSS-ACTOR-CACHED-OFFER");
    await render(component, true);
    expect(text()).toContain("Locked or unavailable");
    await act(async () =>
      second.resolve(listOf([offer(2, { title: "LOCKED-LATE-OFFER" })]))
    );
    expect(text()).not.toContain("LOCKED-LATE-OFFER");
    expect(remote.list).toHaveBeenCalledTimes(2);
    remote.list.mockResolvedValueOnce(
      listOf([offer(3, { title: "FRESH-ACTOR-OFFER" })])
    );
    await render(component);
    expect(text()).toContain("FRESH-ACTOR-OFFER");
    await render(component, true);
    expect(text()).not.toContain("FRESH-ACTOR-OFFER");
    expect(preview().querySelector("a")).toBeNull();
  });

  it.each([
    "loading",
    "anonymous",
    "inactive",
    "password",
    "auth-error",
    "locked",
    "bot",
    "cron",
  ])("makes no offer read for %s account state", async state => {
    if (state === "loading") remote.authLoading = true;
    if (state === "anonymous") remote.user = null;
    if (state === "inactive") remote.user.isActive = false;
    if (state === "password") remote.user.mustChangePassword = true;
    if (state === "auth-error") remote.authError = new Error("Unavailable");
    if (state === "bot") remote.user.isBot = true;
    if (state === "cron") remote.user.isCron = true;
    await render(
      <SupplierAgentOffers
        supplierId={SELECTED_ID}
        supplierName="USAirtours Fixture"
      />,
      state === "locked"
    );
    expect(remote.list).not.toHaveBeenCalled();
    expect(preview().textContent).not.toContain("No live or upcoming offers");
    expect(preview().querySelector("a")).toBeNull();
  });

  it("allows managed resource-only staff but hides and stops reading on resource revocation", async () => {
    const staff = {
      managed: true,
      active: true,
      owner: { id: 99 },
      membership: {
        id: 64,
        permissions: {
          ...DEFAULT_BUSINESS_STAFF_PERMISSIONS,
          resourceAccess: true,
        },
      },
    };
    const component = (
      <SupplierAgentOffers
        supplierId={SELECTED_ID}
        supplierName="USAirtours Fixture"
      />
    );
    await render(component, false, staff);
    expect(remote.list).toHaveBeenCalledTimes(1);
    expect(preview().textContent).toContain("USAirtours current offer 1");
    expectNoPreviewSecrets();
    await render(component, false, {
      ...staff,
      membership: {
        ...staff.membership,
        permissions: { ...staff.membership.permissions, resourceAccess: false },
      },
    });
    expect(remote.list).toHaveBeenCalledTimes(1);
    expect(preview().textContent).not.toContain("USAirtours current offer 1");
    expect(preview().querySelector("a")).toBeNull();
  });
});

describe("real agent Incentives supplier deep-link preset", () => {
  it("uses a validated supplier filter and lets the user change or clear it without reapplying the URL", async () => {
    window.history.replaceState(
      {},
      "",
      `/incentives?supplierId=${SELECTED_ID}`
    );
    const offers = [
      offer(),
      offer(2, {
        supplierId: FIRST_ID,
        supplierName: "First Fixture Supplier",
        title: "First supplier only",
      }),
    ];
    remote.list.mockImplementation(async input => listOf(offers, input));
    await render(<Incentives />);
    expect(remote.list.mock.calls[0][0]).toEqual({
      search: undefined,
      supplierKey: `supplier:${SELECTED_ID}`,
      offerType: undefined,
      destination: undefined,
      page: 1,
      pageSize: 12,
    });
    expect(
      (document.getElementById("offer-supplier") as HTMLSelectElement).value
    ).toBe(`supplier:${SELECTED_ID}`);
    expect(text()).toContain("USAirtours current offer 1");
    expect(text()).not.toContain("First supplier only");
    await choose(`supplier:${FIRST_ID}`);
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: `supplier:${FIRST_ID}`, page: 1 })
    );
    expect(text()).toContain("First supplier only");
    expect(text()).not.toContain("USAirtours current offer 1");
    await click(button("Clear filters"));
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: undefined, page: 1 })
    );
    expect(
      (document.getElementById("offer-supplier") as HTMLSelectElement).value
    ).toBe("");
    expect(text()).toContain("USAirtours current offer 1");
    expect(text()).toContain("First supplier only");
  });

  it("keeps a valid supplier with no active offers selected rather than silently displaying all suppliers", async () => {
    window.history.replaceState({}, "", "/incentives?supplierId=123");
    await render(<Incentives />);
    const select = document.getElementById(
      "offer-supplier"
    ) as HTMLSelectElement;
    expect(select.value).toBe("supplier:123");
    expect(select.selectedOptions[0].textContent).toBe("Supplier #123");
    expect(text()).toContain("No live or upcoming offers found");
    expect(text()).not.toContain("USAirtours current offer");
    await choose("");
    expect(remote.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ supplierKey: undefined })
    );
    expect(text()).toContain("USAirtours current offer 1");
  });

  it.each([
    "",
    "0",
    "-1",
    "01",
    "1.5",
    "NaN",
    "Infinity",
    "1e2",
    "%2B1",
    "%20920",
    "920%20",
    "2147483648",
    "9007199254740992",
    "920&supplierId=920",
    "920&supplierId=410",
  ])(
    "clearly rejects invalid/duplicate supplierId=%s without querying an unfiltered catalogue, and supports explicit recovery",
    async value => {
      window.history.replaceState({}, "", `/incentives?supplierId=${value}`);
      await render(<Incentives />);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "This supplier link is invalid"
      );
      expect(remote.list).not.toHaveBeenCalled();
      expect(text()).not.toContain("No live or upcoming offers found");
      await click(button("Clear filters"));
      expect(remote.list).toHaveBeenCalledTimes(1);
      expect(remote.list).toHaveBeenCalledWith(
        expect.objectContaining({ supplierKey: undefined, page: 1 })
      );
      expect(text()).not.toContain("This supplier link is invalid");
      expect(text()).toContain("USAirtours current offer 1");
    }
  );

  it("does not query the valid preset until account readiness and rejects late results after a lock", async () => {
    window.history.replaceState(
      {},
      "",
      `/incentives?supplierId=${SELECTED_ID}`
    );
    remote.authLoading = true;
    const pending = deferred<any>();
    remote.list.mockReturnValueOnce(pending.promise);
    await render(<Incentives />);
    expect(remote.list).not.toHaveBeenCalled();
    expect(text()).toContain("Checking your account");
    remote.authLoading = false;
    await render(<Incentives />);
    expect(remote.list).toHaveBeenCalledTimes(1);
    expect(remote.list).toHaveBeenCalledWith(
      expect.objectContaining({ supplierKey: `supplier:${SELECTED_ID}` })
    );
    await render(<Incentives />, true);
    await act(async () => pending.resolve(listOf([offer()])));
    expect(text()).not.toContain("USAirtours current offer");
    expect(text()).toContain("Locked or unavailable");
  });

  it("preserves the existing validated offerId authoritative detail route alongside the supplier preset", async () => {
    window.history.replaceState(
      {},
      "",
      `/incentives?supplierId=${SELECTED_ID}&offerId=${offer().id}`
    );
    remote.get.mockRejectedValueOnce(
      new Error("Unavailable authoritative detail")
    );
    await render(<Incentives />);
    expect(remote.get).toHaveBeenCalledTimes(1);
    expect(remote.get).toHaveBeenCalledWith({ id: offer().id });
    expect(
      document.querySelector('[role="dialog"] [role="alert"]')?.textContent
    ).toContain("This offer could not be loaded");
    expect(text()).not.toContain("PRIVATE-BOOKING-CODE");
    expect(remote.list).toHaveBeenCalledTimes(1);
    expect(remote.list).toHaveBeenCalledWith(
      expect.objectContaining({ supplierKey: `supplier:${SELECTED_ID}` })
    );
  });
});
