// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// All UI, including Dialog, Tabs and Select, is real. Only authentication and
// remote tRPC reads/writes are replaced, so these tests need no providers or DB.
const remote = vi.hoisted(() => ({
  role: "agent",
  agentStage: 3,
  suppliers: [] as any[],
  details: {} as Record<number, any>,
  preferredPartners: [] as any[],
  requests: [] as any[],
  attachments: [] as any[],
  queries: [] as Array<{ path: string; input: any; enabled: boolean }>,
  listError: null as Error | null,
  requestPending: false,
  requestLogin: vi.fn(),
  aiChat: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 81, role: remote.role, name: "Fixture agent" },
  }),
}));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, key: string) => {
        const path = parts.join(".");
        if (key === "useQuery")
          return (input: any, options: any = {}) => {
            remote.queries.push({
              path,
              input,
              enabled: options.enabled !== false,
            });
            let data: any;
            switch (path) {
              case "suppliers.list":
                data = remote.listError
                  ? undefined
                  : {
                      suppliers: remote.suppliers,
                      // Deliberately not the number of preferred cards on this page.
                      total: input.preferredOnly ? 37 : 73,
                      totalPages: 4,
                      agentStage: remote.agentStage,
                    };
                break;
              case "suppliers.get":
                data = remote.details[input.id];
                break;
              case "suppliers.categories":
                data = ["Tour operators", "Cruises"];
                break;
              case "suppliers.travelTypes":
                data = ["Adventure", "Honeymoon"];
                break;
              case "suppliers.locations":
                data = ["Kenya", "Maldives"];
                break;
              case "suppliers.preferredPartners":
                data = remote.preferredPartners;
                break;
              case "suppliers.getMyLoginRequests":
                data = remote.requests;
                break;
              case "suppliers.listAttachments":
                data = remote.attachments;
                break;
              case "suppliers.aiSearch":
                data = undefined;
                break;
              default:
                throw new Error(`Unexpected remote query: ${path}`);
            }
            const error = path === "suppliers.list" ? remote.listError : null;
            return {
              data,
              error,
              isError: !!error,
              isLoading: false,
              isFetching: false,
              refetch: remote.refetch,
            };
          };
        if (key === "useMutation")
          return () => {
            if (path === "suppliers.requestLogin")
              return {
                mutate: remote.requestLogin,
                isPending: remote.requestPending,
              };
            if (path === "suppliers.aiChat")
              return { mutate: remote.aiChat, isPending: false };
            throw new Error(`Unexpected remote mutation: ${path}`);
          };
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});

import SupplierDirectory from "./SupplierDirectory";

const SELECTED_ID = 920;
const SECOND_ID = 410;
const makeSupplier = (id: number, name: string) => ({
  id,
  name,
  shortDescription: "Published compact overview",
  description: "<p>Detailed supplier overview for synthetic travellers.</p>",
  categories: "Tour operators;Cruises",
  travelTypes: "Adventure;Honeymoon",
  locations: "Kenya;Maldives",
  publicWebsite: `https://supplier.example.test/${id}/public`,
  tradeWebsite: `https://supplier.example.test/${id}/trade`,
  additionalWebsite: "https://supplier.example.test/additional",
  facebookUrl: "https://facebook.example.test/supplier",
  instagramUrl: "https://instagram.example.test/supplier",
  mediaAssetsUrl: "https://supplier.example.test/media",
  imageUrl: null,
  commission: "12% fixture commission",
  priceTier: "luxury",
  usp: "Local knowledge\nTailored itineraries",
  aiSummary: "Synthetic summary",
  idealClient: "Adventure clients",
  notSuitableFor: "Unaccompanied minors",
  bookingTips: "Confirm live availability\nCheck passport validity",
  generalNotes: "Use the supplier booking reference in correspondence.",
  accountManager: "Casey Fixture",
  phone: "+44 20 7946 0100",
  email: "daytime@supplier.example.test",
  outOfHoursContactName: "Emergency Fixture Team",
  outOfHoursPhone: "+44 20 7946 0999",
  outOfHoursEmail: "urgent@supplier.example.test",
  outOfHoursNotes: "Have the booking reference ready.",
  agencyId: "PRIVATE-AGENCY-920",
  loginUsername: "PRIVATE-USERNAME-920",
  loginPassword: "PRIVATE-PASSWORD-920",
  adminUsername: "ADMIN-USERNAME-920",
  adminPassword: "ADMIN-PASSWORD-920",
  adminNotes: "ADMIN-NOTES-920",
  credentialStage: 2,
  requiresLoginRequest: true,
  loginRequestNotes: "PERSONAL-REQUEST-NOTES-920",
  isActive: 1,
  isPreferredPartner: false,
  preferredPartnerNote: null,
  video1: "https://training.example.test/video-1",
  video2: "https://training.example.test/video-2",
  video3: "https://training.example.test/video-3",
  video4: "https://training.example.test/video-4",
  video5: "https://training.example.test/video-5",
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).React = React;
  vi.clearAllMocks();
  remote.role = "agent";
  remote.agentStage = 3;
  remote.listError = null;
  remote.requestPending = false;
  remote.queries.length = 0;
  remote.requests = [];
  remote.details = {
    [SELECTED_ID]: makeSupplier(SELECTED_ID, "Selected Fixture Supplier"),
    [SECOND_ID]: makeSupplier(SECOND_ID, "First Fixture Supplier"),
    630: {
      ...makeSupplier(630, "Featured Fixture Partner"),
      isPreferredPartner: true,
      preferredPartnerNote: "Preferred fixture benefit",
    },
  };
  // Selected supplier is not the first record; identity must not become an index.
  remote.suppliers = [remote.details[SECOND_ID], remote.details[SELECTED_ID]];
  remote.preferredPartners = [remote.details[630]];
  remote.attachments = [
    {
      id: 80,
      supplierId: SELECTED_ID,
      fileName: "Fixture booking guide.pdf",
      fileUrl: "https://files.example.test/booking-guide.pdf",
      fileSize: 2048,
    },
  ];
  window.history.replaceState({}, "", "/suppliers");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState({}, "", "/");
});

async function render(businessStaffMode = false) {
  await act(async () =>
    root.render(<SupplierDirectory businessStaffMode={businessStaffMode} />)
  );
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
}
function required<T extends Element>(scope: ParentNode, selector: string): T {
  const node = scope.querySelector<T>(selector);
  expect(node, `Expected ${selector}`).not.toBeNull();
  return node!;
}
function button(text: string, scope: ParentNode = document): HTMLButtonElement {
  const node = Array.from(
    scope.querySelectorAll<HTMLButtonElement>("button")
  ).find(candidate => candidate.textContent?.trim() === text);
  expect(node, `Expected button: ${text}`).toBeDefined();
  return node!;
}
function dialog() {
  return required<HTMLElement>(document, '[role="dialog"]');
}
function activePanel() {
  const panel = required<HTMLElement>(
    dialog(),
    '[role="tabpanel"][data-state="active"]'
  );
  expect(panel.hidden).toBe(false);
  return panel;
}
async function openSupplier(
  name = "Selected Fixture Supplier",
  scope: ParentNode = host
) {
  const heading = Array.from(scope.querySelectorAll("h3")).find(
    node => node.textContent === name
  );
  expect(heading).toBeDefined();
  await click(heading!.closest("button")!);
  return dialog();
}
async function selectTab(label: string) {
  const tab = Array.from(
    dialog().querySelectorAll<HTMLElement>('[role="tab"]')
  ).find(node => node.textContent === label);
  expect(tab, `Expected tab: ${label}`).toBeDefined();
  // Radix Tabs activate on mousedown/keyboard, not a synthetic click alone.
  await act(async () =>
    tab!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    )
  );
  expect(tab!.getAttribute("aria-selected")).toBe("true");
  return activePanel();
}
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function choose(label: string, value: string) {
  const trigger = required<HTMLElement>(
    host,
    `[role="combobox"][aria-label="${label}"]`
  );
  await act(async () =>
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    )
  );
  const option = Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]')
  ).find(node => node.textContent?.trim() === value);
  expect(option, `Expected actual Radix option: ${value}`).toBeDefined();
  await click(option!);
  expect(trigger.textContent).toContain(value);
}
function lastQuery(path: string) {
  const query = remote.queries.filter(query => query.path === path).at(-1);
  expect(query, `Expected remote read: ${path}`).toBeDefined();
  return query!;
}
function expectNoWrites() {
  expect(remote.requestLogin).not.toHaveBeenCalled();
  expect(remote.aiChat).not.toHaveBeenCalled();
  expect(remote.refetch).not.toHaveBeenCalled();
  expect(
    remote.queries.some(query => query.path === "suppliers.categories")
  ).toBe(false);
  for (const query of remote.queries.filter(
    query => query.path === "suppliers.list"
  ))
    expect(query.input).not.toHaveProperty("category");
  expect(
    remote.queries.some(
      query => query.path === "suppliers.aiSearch" && query.enabled
    )
  ).toBe(false);
}
async function nextPage() {
  const marker = Array.from(host.querySelectorAll("span")).find(node =>
    /^Page \d+ of 4$/.test(node.textContent ?? "")
  );
  expect(marker).toBeDefined();
  const next = marker!.nextElementSibling as HTMLButtonElement;
  expect(next.tagName).toBe("BUTTON");
  expect(next.disabled).toBe(false);
  await click(next);
  expect(lastQuery("suppliers.list").input.page).toBe(2);
}

const tabNames = [
  "Overview",
  "Offers & incentives",
  "Booking & access",
  "Contacts",
  "Training & resources",
];

describe("SupplierDirectory redesign with actual Radix components", () => {
  it("opens the selected supplier by id, keeps five named tabs and unmounts hidden content", async () => {
    await render();
    await openSupplier();
    expect(dialog().className).toContain("supplier-detail-dialog");
    expect(dialog().textContent).toContain("Selected Fixture Supplier");
    expect(lastQuery("suppliers.get").input).toEqual({ id: SELECTED_ID });
    expect(lastQuery("suppliers.listAttachments").input).toEqual({
      supplierId: SELECTED_ID,
    });
    expect(
      Array.from(dialog().querySelectorAll('[role="tab"]')).map(
        node => node.textContent
      )
    ).toEqual(tabNames);
    expect(activePanel().textContent).toContain("Detailed supplier overview");
    expect(activePanel().textContent).not.toContain("PRIVATE-USERNAME-920");
    for (const label of tabNames.slice(1)) {
      await selectTab(label);
      expect(lastQuery("suppliers.get").input).toEqual({ id: SELECTED_ID });
      for (const hidden of Array.from(
        dialog().querySelectorAll<HTMLElement>(
          '[role="tabpanel"][data-state="inactive"]'
        )
      )) {
        expect(hidden.hidden).toBe(true);
        expect(hidden.textContent).toBe("");
      }
    }
    expectNoWrites();
  });

  it("keeps citation deep links and featured partner opening bound to their real ids", async () => {
    window.history.replaceState({}, "", `/suppliers?supplierId=${SELECTED_ID}`);
    await render();
    expect(dialog().textContent).toContain("Selected Fixture Supplier");
    expect(lastQuery("suppliers.get").input).toEqual({ id: SELECTED_ID });
    await click(button("Close", dialog()));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const shelf = required<HTMLElement>(
      host,
      '[aria-label="Featured preferred partners"]'
    );
    await openSupplier("Featured Fixture Partner", shelf);
    expect(lastQuery("suppliers.get").input).toEqual({ id: 630 });
    expect(lastQuery("suppliers.listAttachments").input).toEqual({
      supplierId: 630,
    });
    expectNoWrites();
  });

  it("honours the backend agentStage lock in Booking without leaking login values", async () => {
    remote.agentStage = 1;
    await render();
    await openSupplier();
    const panel = await selectTab("Booking & access");
    expect(panel.textContent).toContain("Credentials unlock at Stage 2");
    for (const value of [
      "PRIVATE-AGENCY-920",
      "PRIVATE-USERNAME-920",
      "PRIVATE-PASSWORD-920",
    ])
      expect(panel.textContent).not.toContain(value);
    expect(panel.textContent).toContain("Personal Login");
    expect(button("Request Access", panel).disabled).toBe(false);
    expectNoWrites();
  });

  it("preserves unlocked credentials and sends personal access requests only on explicit action with the selected supplierId", async () => {
    remote.agentStage = 2;
    await render();
    await openSupplier();
    let panel = await selectTab("Booking & access");
    expect(panel.textContent).toContain("PRIVATE-USERNAME-920");
    expect(panel.textContent).toContain("PRIVATE-AGENCY-920");
    expect(panel.textContent).not.toContain("Credentials unlock at");
    expect(panel.textContent).not.toContain("PRIVATE-PASSWORD-920");
    await selectTab("Contacts");
    panel = await selectTab("Booking & access");
    expect(panel.textContent).toContain("PERSONAL-REQUEST-NOTES-920");
    expectNoWrites();
    await click(button("Request Access", panel));
    expect(remote.requestLogin).toHaveBeenCalledTimes(1);
    expect(remote.requestLogin).toHaveBeenCalledWith({
      supplierId: SELECTED_ID,
    });
    expect(remote.aiChat).not.toHaveBeenCalled();
  });

  it("shows the selected supplier's pending request instead of a duplicate action", async () => {
    remote.requests = [{ supplierId: SELECTED_ID, status: "pending" }];
    await render();
    await openSupplier();
    const panel = await selectTab("Booking & access");
    expect(panel.textContent).toContain("Request submitted");
    expect(panel.textContent).toContain("The JLT team will set up your login");
    expect(
      Array.from(panel.querySelectorAll("button")).some(node =>
        node.textContent?.includes("Request Access")
      )
    ).toBe(false);
    expectNoWrites();
  });

  it("does not mistake another supplier's pending request or an approved request for this supplier's pending state", async () => {
    remote.requests = [
      { supplierId: SECOND_ID, status: "pending" },
      { supplierId: SELECTED_ID, status: "approved" },
    ];
    await render();
    await openSupplier();
    const panel = await selectTab("Booking & access");
    expect(panel.textContent).not.toContain("Request submitted");
    expect(button("Request Access", panel).disabled).toBe(false);
    expectNoWrites();
  });

  it("disables the personal request while its remote mutation is pending", async () => {
    remote.requestPending = true;
    await render();
    await openSupplier();
    const panel = await selectTab("Booking & access");
    const request = button("Request Access", panel);
    expect(request.disabled).toBe(true);
    await click(request);
    expectNoWrites();
  });

  it.each(["admin", "super_admin"])(
    "permits admin credentials only for the %s role",
    async role => {
      remote.role = role;
      await render();
      await openSupplier();
      const panel = await selectTab("Booking & access");
      expect(panel.textContent).toContain("Admin Credentials (Admin Only)");
      expect(panel.textContent).toContain("ADMIN-USERNAME-920");
      expect(panel.textContent).toContain("ADMIN-NOTES-920");
      expect(panel.textContent).not.toContain("ADMIN-PASSWORD-920");
      expectNoWrites();
    }
  );

  it.each(["agent", "team_leader"])(
    "withholds admin credentials from the %s role even in a stale fixture",
    async role => {
      remote.role = role;
      await render();
      await openSupplier();
      const panel = await selectTab("Booking & access");
      for (const secret of [
        "Admin Credentials (Admin Only)",
        "ADMIN-USERNAME-920",
        "ADMIN-PASSWORD-920",
        "ADMIN-NOTES-920",
      ])
        expect(panel.textContent).not.toContain(secret);
      expectNoWrites();
    }
  );

  it.each(["agent", "admin", "super_admin"])(
    "denies credentials and personal login requests in staff mode even for a stale %s fixture",
    async role => {
      remote.role = role;
      await render(true);
      await openSupplier();
      for (const label of tabNames) {
        const panel = await selectTab(label);
        for (const secret of [
          "PRIVATE-USERNAME-920",
          "PRIVATE-PASSWORD-920",
          "PRIVATE-AGENCY-920",
          "PERSONAL-REQUEST-NOTES-920",
          "ADMIN-USERNAME-920",
          "ADMIN-PASSWORD-920",
          "ADMIN-NOTES-920",
          "Request Access",
          "Admin Credentials (Admin Only)",
        ])
          expect(panel.textContent).not.toContain(secret);
      }
      expect(
        remote.queries.some(
          query =>
            query.path === "suppliers.getMyLoginRequests" && query.enabled
        )
      ).toBe(false);
      expectNoWrites();
    }
  );

  it("shows general contacts only in Contacts while keeping the header trade and public links", async () => {
    await render();
    await openSupplier();
    expect(activePanel().textContent).not.toContain("Casey Fixture");
    const panel = await selectTab("Contacts");
    expect(panel.textContent).toContain("Casey Fixture");
    expect(panel.textContent).toContain("+44 20 7946 0100");
    expect(
      required<HTMLAnchorElement>(
        panel,
        'a[href="mailto:daytime@supplier.example.test"]'
      ).textContent
    ).toContain("daytime@supplier.example.test");
    for (const path of ["trade", "public"])
      expect(
        required<HTMLAnchorElement>(
          dialog(),
          `a[href="https://supplier.example.test/${SELECTED_ID}/${path}"]`
        ).target
      ).toBe("_blank");
    expectNoWrites();
  });

  it("keeps all five training videos, website/media/social resources and attachment URLs in Resources", async () => {
    await render();
    await openSupplier();
    expect(
      activePanel().querySelector(
        'a[href="https://training.example.test/video-1"]'
      )
    ).toBeNull();
    const panel = await selectTab("Training & resources");
    for (let index = 1; index <= 5; index++) {
      const link = required<HTMLAnchorElement>(
        panel,
        `a[href="https://training.example.test/video-${index}"]`
      );
      expect(link.textContent).toContain(`Training Video ${index}`);
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noopener");
      expect(link.rel).toContain("noreferrer");
    }
    for (const url of [
      "https://supplier.example.test/additional",
      "https://facebook.example.test/supplier",
      "https://instagram.example.test/supplier",
      "https://supplier.example.test/media",
      "https://files.example.test/booking-guide.pdf",
    ]) {
      const link = required<HTMLAnchorElement>(panel, `a[href="${url}"]`);
      expect(link.target).toBe("_blank");
      expect(link.rel).toContain("noopener");
    }
    expect(panel.textContent).toContain("Fixture booking guide.pdf");
    expect(panel.textContent).toContain("2.0 KB");
    expectNoWrites();
  });

  it("keeps urgent support outside all tab panels and preserves its expanded state across tab changes", async () => {
    await render();
    await openSupplier();
    const urgent = required<HTMLDetailsElement>(
      dialog(),
      "details.supplier-urgent"
    );
    expect(urgent.open).toBe(false);
    expect(urgent.closest('[role="tabpanel"]')).toBeNull();
    const summary = required<HTMLElement>(urgent, "summary");
    expect(summary.textContent).toContain("Emergency & Out-of-Hours Support");
    await click(summary);
    expect(urgent.open).toBe(true);
    for (const label of tabNames) {
      await selectTab(label);
      expect(dialog().querySelector("details.supplier-urgent")).toBe(urgent);
      expect(urgent.open).toBe(true);
      expect(
        required<HTMLAnchorElement>(urgent, 'a[href="tel:+442079460999"]')
          .textContent
      ).toContain("Call +44 20 7946 0999");
      expect(
        required<HTMLAnchorElement>(
          urgent,
          'a[href="mailto:urgent@supplier.example.test"]'
        ).textContent
      ).toContain("Email urgent support");
      expect(urgent.textContent).toContain("Have the booking reference ready.");
    }
    await click(summary);
    expect(urgent.open).toBe(false);
    expectNoWrites();
  });

  it("passes all top filters to the list query using real input, buttons and Radix options, and clears back to page one", async () => {
    await render();
    for (const path of ["suppliers.travelTypes", "suppliers.locations"])
      expect(lastQuery(path).enabled).toBe(true);
    expect(
      remote.queries.some(query => query.path === "suppliers.categories")
    ).toBe(false);
    expect(host.querySelector('[aria-label="Supplier category"]')).toBeNull();
    expect(
      host.querySelector('[aria-label="Browse supplier categories"]')
    ).toBeNull();
    await nextPage();
    await fill(
      required<HTMLInputElement>(
        host,
        'input[placeholder="Search by supplier name..."]'
      ),
      "safari"
    );
    expect(lastQuery("suppliers.list").input.page).toBe(1);
    await nextPage();
    await choose("Travel type", "Adventure");
    expect(lastQuery("suppliers.list").input.page).toBe(1);
    await nextPage();
    await choose("Destination", "Kenya");
    expect(lastQuery("suppliers.list").input.page).toBe(1);
    await nextPage();
    await click(button("Preferred partners", host));
    expect(lastQuery("suppliers.list").input).toEqual({
      search: "safari",
      travelType: "Adventure",
      location: "Kenya",
      preferredOnly: true,
      page: 1,
      pageSize: 24,
    });
    expect(
      button("Preferred partners", host).getAttribute("aria-pressed")
    ).toBe("true");
    expect(
      host.querySelector('[aria-label="Featured preferred partners"]')
    ).toBeNull();
    await nextPage();
    await click(button("Clear filters", host));
    expect(lastQuery("suppliers.list").input).toEqual({
      search: undefined,
      travelType: undefined,
      location: undefined,
      preferredOnly: undefined,
      page: 1,
      pageSize: 24,
    });
    expect(
      required<HTMLInputElement>(
        host,
        'input[placeholder="Search by supplier name..."]'
      ).value
    ).toBe("");
    expect(
      button("Preferred partners", host).getAttribute("aria-pressed")
    ).toBe("false");
    expect(
      required<HTMLElement>(
        host,
        '[role="combobox"][aria-label="Travel type"]'
      ).textContent
    ).toContain("All travel types");
    expect(
      required<HTMLElement>(
        host,
        '[role="combobox"][aria-label="Destination"]'
      ).textContent
    ).toContain("All destinations");
    expect(button("Clear filters", host).disabled).toBe(true);
    expect(host.textContent).toContain("Page 1 of 4");
    for (const query of remote.queries.filter(
      query => query.path === "suppliers.list"
    ))
      expect(query.input).not.toHaveProperty("category");
    expectNoWrites();
  });

  it("uses the server's preferred count instead of filtering/counting the current page", async () => {
    await render();
    const results = required<HTMLElement>(
      host,
      '[aria-label="Supplier results"]'
    );
    expect(results.querySelectorAll("h3")).toHaveLength(2);
    expect(
      remote.suppliers.filter(supplier => supplier.isPreferredPartner)
    ).toHaveLength(0);
    await click(button("View all preferred partners", host));
    expect(lastQuery("suppliers.list").input.preferredOnly).toBe(true);
    expect(host.textContent).toContain("37 suppliers");
    expect(host.textContent).toContain("Preferred partners only");
    expect(results.querySelectorAll("h3")).toHaveLength(2);
    expectNoWrites();
  });

  // Retain the baseline case identity; its presentation assertions now reflect approved category hiding.
  it.each<[string, boolean]>([
    ["keeps category shortcut buttons functional without side effects", false],
    ["temporarily removes category shortcuts without stale filters in staff mode", true],
  ])("%s", async (_caseName, businessStaffMode) => {
    window.history.replaceState({}, "", "/suppliers?category=Cruises");
    await render(businessStaffMode);
    const filters = required<HTMLElement>(host, '[aria-label="Find suppliers"]');
    expect(filters.querySelectorAll('[role="combobox"]')).toHaveLength(2);
    expect(filters.querySelector('[aria-label="Supplier category"]')).toBeNull();
    expect(
      filters.querySelector('[aria-label="Browse supplier categories"]')
    ).toBeNull();
    for (const label of ["All suppliers", "Tour operators", "Cruises"])
      expect(
        Array.from(filters.querySelectorAll("button")).some(
          node => node.textContent?.trim() === label
        )
      ).toBe(false);
    expect(filters.textContent).not.toContain("All supplier categories");
    expect(filters.textContent).not.toContain(" in Cruises");
    expect(button("Clear filters", host).disabled).toBe(true);
    expect(lastQuery("suppliers.list").input).toEqual({
      search: undefined,
      travelType: undefined,
      location: undefined,
      preferredOnly: undefined,
      page: 1,
      pageSize: 24,
    });
    expect(
      host.querySelector('[aria-label="Featured preferred partners"]')
    ).not.toBeNull();
    const results = required<HTMLElement>(host, '[aria-label="Supplier results"]');
    expect(results.querySelectorAll("h3")).toHaveLength(2);
    expect(results.textContent).toContain("Tour operators · Cruises");
    await nextPage();
    expect(lastQuery("suppliers.list").input).not.toHaveProperty("category");
    expect(button("Clear filters", host).disabled).toBe(true);
    await openSupplier();
    expect(dialog().textContent).toContain("Tour operators · Cruises");
    expect(lastQuery("suppliers.get").input).toEqual({ id: SELECTED_ID });
    expect(remote.details[SELECTED_ID].categories).toBe("Tour operators;Cruises");
    expect(
      remote.queries.some(query => query.path === "suppliers.categories")
    ).toBe(false);
    expectNoWrites();
  });

  it("shows an explicit read failure rather than misreporting an empty supplier directory", async () => {
    remote.listError = new Error("Synthetic supplier read failed");
    remote.preferredPartners = [];
    await render();
    const alert = required<HTMLElement>(host, '[role="alert"]');
    expect(alert.textContent).toContain(
      "Supplier information could not be loaded"
    );
    expect(alert.textContent).toContain(
      "no supplier records have been changed"
    );
    expect(host.textContent).not.toContain("No suppliers found");
    expect(host.querySelector('[aria-label="Supplier results"] h3')).toBeNull();
    expectNoWrites();
  });

  it("preserves ordinary-agent AI controls as opt-in without calling an AI provider", async () => {
    await render();
    await click(button("AI Chat", host));
    expect(host.textContent).toContain("AI Supplier Assistant");
    expect(
      host.querySelector('textarea[placeholder="Describe the trip..."]')
    ).not.toBeNull();
    const aiSearch = Array.from(
      host.querySelectorAll<HTMLButtonElement>("button")
    ).find(node => node.textContent?.includes("Use AI Search"));
    expect(aiSearch).toBeDefined();
    await click(aiSearch!);
    expect(
      host.querySelector('input[placeholder*="luxury honeymoon Maldives"]')
    ).not.toBeNull();
    expectNoWrites();
  });

  it("excludes AI controls and enabled AI reads from the business-staff directory", async () => {
    await render(true);
    expect(host.textContent).toContain(
      "Supplier information, contacts and training resources"
    );
    expect(host.textContent).not.toContain("AI Chat");
    expect(host.textContent).not.toContain("Use AI Search");
    expect(
      host.querySelector('textarea[placeholder="Describe the trip..."]')
    ).toBeNull();
    expect(
      remote.queries.some(
        query => query.path === "suppliers.aiSearch" && query.enabled
      )
    ).toBe(false);
    expectNoWrites();
  });
});
