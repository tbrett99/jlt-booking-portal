// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPLIER_CATEGORIES, TRAVEL_TYPES } from "@shared/supplier-taxonomy";

const state = vi.hoisted(() => {
  const names = [
    "create",
    "update",
    "uploadLogo",
    "uploadAttachment",
    "deleteAttachment",
    "scrapeWebsite",
    "analyseVideo",
  ] as const;
  return {
    mutations: Object.fromEntries(names.map(name => [name, vi.fn()])) as Record<
      (typeof names)[number],
      ReturnType<typeof vi.fn>
    >,
    callbacks: {} as Record<
      string,
      { onSuccess: (data?: any) => void; onError: (error: Error) => void }
    >,
    pending: {} as Record<string, boolean>,
    attachments: [] as any[],
    attachmentsQuery: vi.fn(),
    refetch: vi.fn(),
    onClose: vi.fn(),
    onSuccess: vi.fn(),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    network: vi.fn(() => {
      throw new Error("Network forbidden in supplier classification DOM tests");
    }),
  };
});

vi.mock("@/lib/trpc", () => {
  const authUser = {
    id: 901,
    openId: "synthetic-human-admin",
    name: "Synthetic human administrator",
    email: "admin@example.test",
    role: "admin",
    isActive: true,
    portalStatus: "active",
    readOnly: false,
    mustChangePassword: false,
    isBot: false,
    isCron: false,
  };
  const utils = {
    auth: {
      me: {
        setData: () => {},
        invalidate: async () => {},
      },
    },
    client: {
      supplierIncentives: {
        adminOverview: {
          query: async () => ({ revision: 0, offers: [], history: [] }),
        },
      },
    },
  };
  function mutation(name: keyof typeof state.mutations) {
    return {
      useMutation: (options: (typeof state.callbacks)[string]) => {
        state.callbacks[name] = options;
        return {
          mutate: state.mutations[name],
          mutateAsync: state.mutations[name],
          isPending: state.pending[name] ?? false,
        };
      },
    };
  }
  return {
    trpc: {
      useUtils: () => utils,
      auth: {
        me: {
          useQuery: () => ({
            data: authUser,
            isLoading: false,
            error: null,
            refetch: async () => ({ data: authUser }),
          }),
        },
        logout: {
          useMutation: () => ({
            mutate: () => {},
            mutateAsync: async () => {},
            isPending: false,
            error: null,
          }),
        },
      },
      suppliers: {
        create: mutation("create"),
        update: mutation("update"),
        uploadLogo: mutation("uploadLogo"),
        uploadAttachment: mutation("uploadAttachment"),
        deleteAttachment: mutation("deleteAttachment"),
        scrapeWebsite: mutation("scrapeWebsite"),
        analyseVideo: mutation("analyseVideo"),
        listAttachments: {
          useQuery: (input: unknown, options: unknown) => {
            state.attachmentsQuery(input, options);
            return {
              data: state.attachments,
              isLoading: false,
              refetch: state.refetch,
            };
          },
        },
      },
    },
  };
});
vi.mock("sonner", () => ({
  toast: {
    success: state.toastSuccess,
    error: state.toastError,
    info: vi.fn(),
  },
}));

// The form, Dialog, Input, Button, Select, and all DOM handlers are real.
// Only RPC transport and toast delivery are mocked; no DB/provider is imported.
import { SupplierFormDialog } from "./SupplierFormDialog";

type Supplier = NonNullable<
  React.ComponentProps<typeof SupplierFormDialog>["editSupplier"]
>;
let root: Root;
let container: HTMLDivElement;

function supplier(overrides: Partial<Supplier> = {}): Supplier {
  return {
    id: 723,
    name: "Synthetic supplier",
    categories: "Legacy custom category;Tour Operator;Luxury",
    travelTypes: "Verified custom style;Beach",
    commission: "13%",
    loginUsername: "agent-example",
    loginPassword: "synthetic-agent-password",
    credentialStage: 3,
    isActive: 1,
    imageUrl: null,
    accountManager: "Synthetic account manager",
    description: "Original description",
    shortDescription: "Original short description",
    publicWebsite: "https://supplier.example.test",
    tradeWebsite: "https://trade.example.test",
    additionalWebsite: "https://extra.example.test",
    agencyId: "synthetic-agency",
    facebookUrl: "https://facebook.example.test",
    instagramUrl: "https://instagram.example.test",
    mediaAssetsUrl: "https://media.example.test",
    phone: "01234 555 001",
    email: "supplier@example.test",
    outOfHoursContactName: "Synthetic emergency team",
    outOfHoursPhone: "01234 555 002",
    outOfHoursEmail: "urgent@example.test",
    outOfHoursNotes: "For verified emergencies",
    generalNotes: "Original general notes",
    video1: "https://www.loom.com/share/synthetic-video",
    video2: "https://www.loom.com/share/synthetic-video-2",
    video3: "https://www.loom.com/share/synthetic-video-3",
    video4: "https://www.loom.com/share/synthetic-video-4",
    video5: "https://www.loom.com/share/synthetic-video-5",
    locations: "Spain;Greece",
    adminUsername: "synthetic-admin",
    adminPassword: "synthetic-admin-password",
    adminNotes: "Original private admin notes",
    requiresLoginRequest: true,
    loginRequestNotes: "Preserve personal-login setup notes",
    isPreferredPartner: true,
    preferredPartnerNote: "Preserve preferred partner note",
    ...overrides,
  };
}

function originalPayload(s: Supplier) {
  return {
    name: s.name,
    description: s.description || undefined,
    shortDescription: s.shortDescription || undefined,
    publicWebsite: s.publicWebsite || undefined,
    tradeWebsite: s.tradeWebsite || undefined,
    agencyId: s.agencyId || undefined,
    loginUsername: s.loginUsername || undefined,
    loginPassword: s.loginPassword || undefined,
    commission: s.commission || undefined,
    facebookUrl: s.facebookUrl || undefined,
    instagramUrl: s.instagramUrl || undefined,
    mediaAssetsUrl: s.mediaAssetsUrl || undefined,
    additionalWebsite: s.additionalWebsite || undefined,
    accountManager: s.accountManager || undefined,
    phone: s.phone || undefined,
    email: s.email || undefined,
    outOfHoursContactName: s.outOfHoursContactName?.trim() || null,
    outOfHoursPhone: s.outOfHoursPhone?.trim() || null,
    outOfHoursEmail: s.outOfHoursEmail?.trim() || null,
    outOfHoursNotes: s.outOfHoursNotes?.trim() || null,
    generalNotes: s.generalNotes || undefined,
    video1: s.video1 || undefined,
    video2: s.video2 || undefined,
    video3: s.video3 || undefined,
    video4: s.video4 || undefined,
    video5: s.video5 || undefined,
    categories: s.categories || undefined,
    locations: s.locations || undefined,
    imageUrl: s.imageUrl || undefined,
    adminUsername: s.adminUsername || undefined,
    adminPassword: s.adminPassword || undefined,
    adminNotes: s.adminNotes || undefined,
    credentialStage: s.credentialStage,
    requiresLoginRequest: s.requiresLoginRequest ?? false,
    loginRequestNotes: s.loginRequestNotes || undefined,
    isPreferredPartner: s.isPreferredPartner ?? false,
    preferredPartnerNote: s.preferredPartnerNote || undefined,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  state.callbacks = {};
  state.pending = {};
  state.attachments = [];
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
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
  expect(state.mutations.uploadLogo).not.toHaveBeenCalled();
  expect(state.mutations.uploadAttachment).not.toHaveBeenCalled();
  expect(state.mutations.deleteAttachment).not.toHaveBeenCalled();
  expect(state.refetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(editSupplier: Supplier | null, open = true) {
  await act(async () =>
    root.render(
      <SupplierFormDialog
        open={open}
        editSupplier={editSupplier}
        onClose={state.onClose}
        onSuccess={state.onSuccess}
      />
    )
  );
}
function input(id: string) {
  const node = document.getElementById(id) as HTMLInputElement | null;
  expect(node, `input ${id}`).toBeTruthy();
  return node!;
}
function button(text: string) {
  const node = Array.from(
    document.querySelectorAll<HTMLButtonElement>("button")
  ).find(node => node.textContent?.trim() === text);
  expect(node, `button ${text}`).toBeTruthy();
  return node!;
}
function suggested(groupLabel: string, text: string) {
  const group = document.querySelector(
    `[role="group"][aria-label="${groupLabel}"]`
  );
  const node = Array.from(
    group?.querySelectorAll<HTMLButtonElement>("button") ?? []
  ).find(node => node.textContent?.trim() === text);
  expect(node, `suggestion ${text}`).toBeTruthy();
  return node!;
}
async function fill(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
}

function expectOnlySave(kind: "create" | "update") {
  expect(state.mutations[kind]).toHaveBeenCalledTimes(1);
  expect(
    state.mutations[kind === "create" ? "update" : "create"]
  ).not.toHaveBeenCalled();
  expect(state.mutations.scrapeWebsite).not.toHaveBeenCalled();
  expect(state.mutations.analyseVideo).not.toHaveBeenCalled();
  expect(state.onSuccess).not.toHaveBeenCalled();
  expect(state.onClose).not.toHaveBeenCalled();
}

describe("actual admin supplier classification form", () => {
  it("hydrates multiple travel types and retains every original field and update payload", async () => {
    const existing = supplier();
    await mount(existing);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Supplier classification"
    );
    expect(input("supplier-categories").value).toBe(existing.categories);
    expect(input("supplier-travel-types").value).toBe(existing.travelTypes);
    expect(
      input("supplier-travel-types").getAttribute("aria-describedby")
    ).toBe("supplier-travel-types-help");
    expect(
      document.getElementById("supplier-travel-types-help")?.textContent
    ).toContain("Only add types you have verified");
    expect(
      document.getElementById("supplier-travel-types-help")?.textContent
    ).toContain("separate from supplier categories");
    expect(
      document.getElementById("requiresLoginRequest") as HTMLInputElement
    ).toHaveProperty("checked", true);
    expect(
      document.getElementById("isPreferredPartner") as HTMLInputElement
    ).toHaveProperty("checked", true);
    expect(document.querySelector('[role="combobox"]')?.textContent).toContain(
      "Stage 3"
    );
    expect(document.body.textContent).toContain("Admin-Only Credentials");
    expect(button("Upload Logo").disabled).toBe(false);
    expect(button("Upload File").disabled).toBe(false);
    expect(state.attachmentsQuery).toHaveBeenLastCalledWith(
      { supplierId: existing.id },
      { enabled: true }
    );
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id,
      ...originalPayload(existing),
      travelTypes: existing.travelTypes,
    });
    expectOnlySave("update");
  });

  it("saves user-edited multiple travel types without replacing legacy category data", async () => {
    const existing = supplier({
      categories: "Legacy;Luxury;Family",
      travelTypes: null,
    });
    await mount(existing);
    await fill(
      input("supplier-travel-types"),
      " Family ; Beach ; Verified custom style ; "
    );
    expect(input("supplier-categories").value).toBe("Legacy;Luxury;Family");
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id,
      ...originalPayload(existing),
      travelTypes: "Family;Beach;Verified custom style",
    });
    expectOnlySave("update");
  });

  it.each(["", " ;  ; "])(
    "sends explicit null when all travel types are cleared (%j)",
    async value => {
      const existing = supplier();
      await mount(existing);
      await fill(input("supplier-travel-types"), value);
      await click(button("Save Changes"));
      const payload = state.mutations.update.mock.calls[0][0];
      expect(payload).toEqual({
        id: existing.id,
        ...originalPayload(existing),
        travelTypes: null,
      });
      expect(Object.hasOwn(payload, "travelTypes")).toBe(true);
      expectOnlySave("update");
    }
  );

  it.each([null, undefined])(
    "leaves an untagged existing supplier untagged (%s), without inferred tags",
    async travelTypes => {
      const existing = supplier({
        travelTypes,
        categories: "Luxury;Family;Beach;Legacy",
      });
      await mount(existing);
      expect(input("supplier-travel-types").value).toBe("");
      for (const node of Array.from(
        document.querySelectorAll(
          '[aria-label="Suggested travel types"] button'
        )
      ))
        expect(node.getAttribute("aria-pressed")).toBe("false");
      await click(button("Save Changes"));
      expect(state.mutations.update).toHaveBeenCalledWith({
        id: existing.id,
        ...originalPayload(existing),
        travelTypes: null,
      });
      expectOnlySave("update");
    }
  );

  it("lets admins edit supplier categories independently while preserving travel types", async () => {
    const existing = supplier();
    await mount(existing);
    await fill(
      input("supplier-categories"),
      "Custom operator;Hotel;Original style category"
    );
    expect(input("supplier-travel-types").value).toBe(existing.travelTypes);
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id,
      ...originalPayload(existing),
      categories: "Custom operator;Hotel;Original style category",
      travelTypes: existing.travelTypes,
    });
    expectOnlySave("update");
  });

  it("adds and removes multiple suggested travel types only on explicit user clicks, retaining custom tags", async () => {
    const existing = supplier({ travelTypes: "Verified custom style" });
    await mount(existing);
    const [first, second] = TRAVEL_TYPES;
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    await click(suggested("Suggested travel types", first));
    await click(suggested("Suggested travel types", second));
    expect(input("supplier-travel-types").value).toBe(
      `Verified custom style;${first};${second}`
    );
    expect(
      suggested("Suggested travel types", first).getAttribute("aria-pressed")
    ).toBe("true");
    expect(input("supplier-categories").value).toBe(existing.categories);
    for (const mutation of Object.values(state.mutations))
      expect(mutation).not.toHaveBeenCalled();
    await click(suggested("Suggested travel types", first));
    expect(input("supplier-travel-types").value).toBe(
      `Verified custom style;${second}`
    );
    expect(
      suggested("Suggested travel types", first).getAttribute("aria-pressed")
    ).toBe("false");
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id,
      ...originalPayload(existing),
      travelTypes: `Verified custom style;${second}`,
    });
    expectOnlySave("update");
  });

  it("matches suggested travel types case-insensitively without losing unrelated custom tags", async () => {
    const first = TRAVEL_TYPES[0];
    await mount(supplier({ travelTypes: `Custom; ${first.toUpperCase()} ` }));
    expect(
      suggested("Suggested travel types", first).getAttribute("aria-pressed")
    ).toBe("true");
    await click(suggested("Suggested travel types", first));
    expect(input("supplier-travel-types").value).toBe("Custom");
  });

  it("adds an explicitly chosen supplier category without rewriting existing categories or travel types", async () => {
    const existing = supplier({ categories: "Legacy exact spelling;" });
    await mount(existing);
    const first = SUPPLIER_CATEGORIES[0];
    await click(suggested("Suggested supplier categories", first));
    expect(input("supplier-categories").value).toBe(
      `Legacy exact spelling;${first}`
    );
    expect(input("supplier-travel-types").value).toBe(existing.travelTypes);
    expect(suggested("Suggested supplier categories", first).disabled).toBe(
      true
    );
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id,
      ...originalPayload(existing),
      categories: `Legacy exact spelling;${first}`,
      travelTypes: existing.travelTypes,
    });
    expectOnlySave("update");
  });

  it.each(["scrapeWebsite", "analyseVideo"] as const)(
    "preserves entered travel types through %s and retains the original AI request and field merge",
    async kind => {
      const existing = supplier();
      await mount(existing);
      await fill(
        input("supplier-travel-types"),
        "Verified style one;Verified style two"
      );
      await click(
        button(
          kind === "scrapeWebsite" ? "Auto-fill from website" : "Analyse video"
        )
      );
      expect(state.mutations[kind]).toHaveBeenCalledTimes(1);
      expect(state.mutations[kind]).toHaveBeenCalledWith(
        kind === "scrapeWebsite"
          ? { url: existing.publicWebsite }
          : { videoUrl: existing.video1, supplierId: existing.id }
      );
      expect(state.mutations.update).not.toHaveBeenCalled();
      expect(state.mutations.create).not.toHaveBeenCalled();
      const autoFilled = {
        name: "Website supplier name",
        supplierName: "Video supplier name",
        description: "Autofilled description",
        categories: "Autofilled category",
        locations: "Italy",
        bookingTips: "Synthetic booking tips",
        travelTypes: "Unverified AI tag;Should not be applied",
      };
      await act(async () => state.callbacks[kind].onSuccess(autoFilled));
      expect(input("supplier-travel-types").value).toBe(
        "Verified style one;Verified style two"
      );
      expect(input("supplier-categories").value).toBe("Autofilled category");
      await click(button("Save Changes"));
      expect(state.mutations.update).toHaveBeenCalledWith({
        id: existing.id,
        ...originalPayload(existing),
        name:
          kind === "scrapeWebsite" ? autoFilled.name : autoFilled.supplierName,
        description: autoFilled.description,
        categories: autoFilled.categories,
        locations: autoFilled.locations,
        generalNotes:
          kind === "analyseVideo"
            ? `${existing.generalNotes}\n\n${autoFilled.bookingTips}`
            : existing.generalNotes,
        travelTypes: "Verified style one;Verified style two",
      });
      expect(
        state.mutations[
          kind === "scrapeWebsite" ? "analyseVideo" : "scrapeWebsite"
        ]
      ).not.toHaveBeenCalled();
      expect(state.onClose).not.toHaveBeenCalled();
      expect(state.onSuccess).not.toHaveBeenCalled();
    }
  );

  it("creates an untagged supplier without guessing tags and retains name validation and original create defaults", async () => {
    await mount(null);
    expect(button("Create Supplier").disabled).toBe(true);
    expect(input("supplier-categories").value).toBe("");
    expect(input("supplier-travel-types").value).toBe("");
    expect(document.body.textContent).not.toContain("Upload File");
    expect(state.attachmentsQuery).toHaveBeenLastCalledWith(
      { supplierId: 0 },
      { enabled: false }
    );
    await click(button("Create Supplier"));
    expect(state.mutations.create).not.toHaveBeenCalled();
    await fill(
      document.querySelector<HTMLInputElement>(
        'input[placeholder="e.g. Abercrombie & Kent"]'
      )!,
      "New synthetic supplier"
    );
    await click(button("Create Supplier"));
    const payload = state.mutations.create.mock.calls[0][0];
    const expectedOriginal = Object.fromEntries(
      Object.entries(originalPayload(supplier())).map(([key]) => [
        key,
        undefined,
      ])
    );
    Object.assign(expectedOriginal, {
      name: "New synthetic supplier",
      outOfHoursContactName: null,
      outOfHoursPhone: null,
      outOfHoursEmail: null,
      outOfHoursNotes: null,
      credentialStage: 2,
      requiresLoginRequest: false,
      isPreferredPartner: false,
    });
    expect(payload).toEqual({ ...expectedOriginal, travelTypes: null });
    expect(payload).not.toHaveProperty("id");
    expectOnlySave("create");
  });

  it("creates with multiple explicitly entered travel types and keeps category input separate", async () => {
    await mount(null);
    await fill(
      document.querySelector<HTMLInputElement>(
        'input[placeholder="e.g. Abercrombie & Kent"]'
      )!,
      "New tagged supplier"
    );
    await fill(input("supplier-categories"), "Hotel;Custom category");
    await fill(input("supplier-travel-types"), " Beach ; Family ; ");
    await click(button("Create Supplier"));
    expect(state.mutations.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "New tagged supplier",
        categories: "Hotel;Custom category",
        travelTypes: "Beach;Family",
        credentialStage: 2,
        requiresLoginRequest: false,
        isPreferredPartner: false,
      })
    );
    expectOnlySave("create");
  });

  it.each(["create", "update"] as const)(
    "retains the %s save pending guard",
    async kind => {
      state.pending[kind] = true;
      await mount(kind === "create" ? null : supplier());
      if (kind === "create")
        await fill(
          document.querySelector<HTMLInputElement>(
            'input[placeholder="e.g. Abercrombie & Kent"]'
          )!,
          "Pending synthetic supplier"
        );
      await fill(input("supplier-travel-types"), "Verified style");
      const save = button(
        kind === "create" ? "Create Supplier" : "Save Changes"
      );
      expect(save.disabled).toBe(true);
      await click(save);
      for (const mutation of Object.values(state.mutations))
        expect(mutation).not.toHaveBeenCalled();
    }
  );

  it.each(["create", "update"] as const)(
    "preserves original %s success callbacks and resets only a successful create",
    async kind => {
      await mount(kind === "create" ? null : supplier());
      if (kind === "create")
        await fill(
          document.querySelector<HTMLInputElement>(
            'input[placeholder="e.g. Abercrombie & Kent"]'
          )!,
          "Saved synthetic supplier"
        );
      await fill(input("supplier-travel-types"), "Verified one;Verified two");
      await click(
        button(kind === "create" ? "Create Supplier" : "Save Changes")
      );
      expect(state.onClose).not.toHaveBeenCalled();
      expect(state.onSuccess).not.toHaveBeenCalled();
      await act(async () => state.callbacks[kind].onSuccess({ id: 723 }));
      expect(state.onSuccess).toHaveBeenCalledTimes(1);
      expect(state.onClose).toHaveBeenCalledTimes(1);
      expect(state.toastSuccess).toHaveBeenCalledWith(
        kind === "create" ? "Supplier created" : "Supplier updated"
      );
      expect(input("supplier-travel-types").value).toBe(
        kind === "create" ? "" : "Verified one;Verified two"
      );
    }
  );

  it("retains draft and original error behavior after a failed update", async () => {
    await mount(supplier());
    await fill(
      input("supplier-travel-types"),
      "Verified draft one;Verified draft two"
    );
    await click(button("Save Changes"));
    await act(async () =>
      state.callbacks.update.onError(new Error("Synthetic save failure"))
    );
    expect(state.toastError).toHaveBeenCalledWith("Synthetic save failure");
    expect(input("supplier-travel-types").value).toBe(
      "Verified draft one;Verified draft two"
    );
    expect(state.onClose).not.toHaveBeenCalled();
    expect(state.onSuccess).not.toHaveBeenCalled();
  });

  it("replaces travel-type draft when changing selected suppliers and clears it for a fresh create", async () => {
    await mount(supplier());
    await fill(input("supplier-travel-types"), "Unsaved supplier-one style");
    await mount(
      supplier({
        id: 724,
        travelTypes: "Supplier two style",
        categories: "Supplier two category",
      })
    );
    expect(input("supplier-travel-types").value).toBe("Supplier two style");
    expect(input("supplier-categories").value).toBe("Supplier two category");
    await mount(null);
    expect(input("supplier-travel-types").value).toBe("");
    expect(input("supplier-categories").value).toBe("");
    for (const mutation of Object.values(state.mutations))
      expect(mutation).not.toHaveBeenCalled();
  });

  it("keeps Cancel as close-only with no mutation or success callback", async () => {
    await mount(supplier());
    await fill(input("supplier-travel-types"), "Unsaved style");
    await click(button("Cancel"));
    expect(window.confirm).toHaveBeenCalledWith("Discard unsaved supplier changes? Your draft will be lost.");
    expect(state.onClose).toHaveBeenCalledTimes(1);
    expect(state.onSuccess).not.toHaveBeenCalled();
    for (const mutation of Object.values(state.mutations))
      expect(mutation).not.toHaveBeenCalled();
  });
});
