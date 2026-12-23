// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
      throw new Error("Network forbidden in supplier editor annotation DOM tests");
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
  vi.resetAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(false);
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
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fictional-supplier-logo");
  vi.stubGlobal("FileReader", class {
    result = "data:image/png;base64,c3ludGhldGlj";
    onload: (() => void) | null = null;
    readAsDataURL() { this.onload?.(); }
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(state.network).not.toHaveBeenCalled();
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
      node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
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

async function dismiss(kind: "Cancel" | "Close" | "Escape" | "outside") {
  if (kind === "Cancel") return click(button("Cancel"));
  if (kind === "Close") return click(button("Close"));
  await act(async () => {
    if (kind === "Escape") {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    } else {
      document.querySelector('[data-slot="dialog-overlay"]')!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "mouse", button: 0 })
      );
    }
  });
}
async function upload(label: string, file: File) {
  const node = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  expect(node).toBeTruthy();
  await act(async () => {
    Object.defineProperty(node, "files", { configurable: true, value: [file] });
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("approved full-screen supplier editor", () => {
  it("uses full-screen structure, a separately scrollable body and persistent accessible actions without a fixed rail", async () => {
    await mount(supplier());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.classList.contains("fullscreensupplier-editor")).toBe(true);
    expect(dialog.className).not.toContain("max-w-6xl");
    expect(dialog.querySelector(".supplier-editor-header")?.contains(button("Close"))).toBe(true);
    expect(dialog.querySelector(".supplier-editor-footer")?.contains(button("Save Changes"))).toBe(true);
    expect(dialog.querySelector(".supplier-editor-footer")?.contains(button("Cancel"))).toBe(true);
    expect(dialog.querySelector(".supplier-editor-body")?.contains(button("Save Changes"))).toBe(false);
    expect(dialog.querySelector(".supplier-editor-layout")?.className).not.toContain("340px");
    expect(dialog.querySelector("aside")).toBeNull();
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toContain("Save your changes");
    expect(button("Close").getAttribute("aria-label")).toBe("Close supplier editor");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("No unsaved changes");
    for (const node of Array.from(dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type="file"]), textarea'))) {
      expect(node.getAttribute("aria-label") || node.labels?.length, `accessible name for ${node.id}`).toBeTruthy();
    }
    const combo = dialog.querySelector('[role="combobox"]')!;
    expect(document.querySelector(`label[for="${combo.id}"]`)?.textContent).toBe("Credential Stage");
    expect(input("supplier-name").required).toBe(true);
    expect(input("supplier-shortDescription").value).toBe("Original short description");
  });

  it.each(["Cancel", "Close", "Escape", "outside"] as const)("warns before dirty %s dismissal and preserves a rejected draft", async kind => {
    await mount(supplier());
    await fill(input("supplier-name"), "Unsaved fictional supplier");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Unsaved changes");
    await dismiss(kind);
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledWith("Discard unsaved supplier changes? Your draft will be lost.");
    expect(state.onClose).not.toHaveBeenCalled();
    expect(input("supplier-name").value).toBe("Unsaved fictional supplier");
    vi.mocked(window.confirm).mockReturnValue(true);
    await dismiss(kind);
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(state.onClose).toHaveBeenCalledTimes(1);
    expect(state.onSuccess).not.toHaveBeenCalled();
    for (const mutation of Object.values(state.mutations)) expect(mutation).not.toHaveBeenCalled();
  });

  it("does not prompt for reverted draft and resets a reopened create draft", async () => {
    const existing = supplier();
    await mount(existing);
    await fill(input("supplier-name"), "Temporary draft");
    await fill(input("supplier-name"), existing.name);
    await dismiss("Cancel");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(state.onClose).toHaveBeenCalledTimes(1);
    await mount(null);
    await fill(input("supplier-name"), "Unsaved new supplier");
    await mount(null, false);
    await mount(null);
    expect(input("supplier-name").value).toBe("");
    expect(document.querySelector('[role="status"]')?.textContent).toBe("No unsaved changes");
    await dismiss("Close");
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("locks duplicate saves and dismissals immediately, preserves exact operational payload and closes success without warning", async () => {
    const existing = supplier();
    await mount(existing);
    await fill(input("supplier-commission"), "14.5%");
    await fill(input("supplier-outOfHoursContactName"), "  Fictional duty team  ");
    await fill(input("supplier-shortDescription"), "Edited supplier summary");
    await act(async () => {
      button("Save Changes").click();
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      button("Close").click();
    });
    expect(state.mutations.update).toHaveBeenCalledTimes(1);
    expect(state.mutations.update).toHaveBeenCalledWith({
      id: existing.id, ...originalPayload(existing), travelTypes: existing.travelTypes,
      commission: "14.5%", shortDescription: "Edited supplier summary", outOfHoursContactName: "Fictional duty team",
    });
    expect(button("Save Changes").disabled).toBe(true);
    expect(button("Close").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(document.querySelector("fieldset")?.disabled).toBe(true);
    await dismiss("Escape");
    await dismiss("outside");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(state.onClose).not.toHaveBeenCalled();
    await act(async () => state.callbacks.update.onSuccess({ ok: true }));
    expect(state.onSuccess).toHaveBeenCalledTimes(1);
    expect(state.onClose).toHaveBeenCalledTimes(1);
    expect(window.confirm).not.toHaveBeenCalled();
    await act(async () => state.callbacks.update.onSuccess({ ok: true }));
    expect(state.onClose).toHaveBeenCalledTimes(1);
  });

  it("retains failed save draft, releases lock and allows an explicit retry", async () => {
    await mount(supplier());
    await fill(input("supplier-name"), "Failed fictional draft");
    await click(button("Save Changes"));
    await act(async () => state.callbacks.update.onError(new Error("Synthetic rejection")));
    expect(state.toastError).toHaveBeenCalledWith("Synthetic rejection");
    expect(button("Save Changes").disabled).toBe(false);
    await dismiss("Cancel");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(input("supplier-name").value).toBe("Failed fictional draft");
    expect(state.onClose).not.toHaveBeenCalled();
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledTimes(2);
  });

  it.each(["scrapeWebsite", "analyseVideo"] as const)("retains %s request and blocks repeats/pending dismissal without losing entered tags", async kind => {
    const existing = supplier();
    await mount(existing);
    await fill(input("supplier-travel-types"), "Verified custom style");
    const label = kind === "scrapeWebsite" ? "Auto-fill from website" : "Analyse video";
    await act(async () => { button(label).click(); button(label).click(); });
    expect(state.mutations[kind]).toHaveBeenCalledTimes(1);
    expect(state.mutations[kind]).toHaveBeenCalledWith(kind === "scrapeWebsite"
      ? { url: existing.publicWebsite }
      : { videoUrl: existing.video1, supplierId: existing.id });
    expect(button("Save Changes").disabled).toBe(true);
    await dismiss("Escape");
    expect(state.onClose).not.toHaveBeenCalled();
    expect(window.confirm).not.toHaveBeenCalled();
    await act(async () => state.callbacks[kind].onSuccess({ name: "Fictional website name", supplierName: "Fictional video name", description: "Long fictional AI summary", travelTypes: "Never inferred" }));
    expect(input("supplier-travel-types").value).toBe("Verified custom style");
    expect(button("Save Changes").disabled).toBe(false);
    await dismiss("Cancel");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(state.onClose).not.toHaveBeenCalled();
  });

  it("retains existing-supplier logo and attachment uploads and exact DTOs", async () => {
    const existing = supplier();
    await mount(existing);
    state.mutations.uploadLogo.mockResolvedValue({ url: "https://assets.example.test/supplier.webp" });
    await upload("Upload supplier logo", new File(["logo"], "fictional-logo.png", { type: "image/png" }));
    expect(state.mutations.uploadLogo).toHaveBeenCalledWith({ supplierId: existing.id, fileBase64: "c3ludGhldGlj", mimeType: "image/png", fileName: "fictional-logo.png" });
    await act(async () => state.callbacks.uploadLogo.onSuccess({ url: "https://assets.example.test/supplier.webp" }));
    expect(document.querySelector<HTMLImageElement>('img[alt="Logo preview"]')?.src).toBe("https://assets.example.test/supplier.webp");
    state.mutations.uploadAttachment.mockResolvedValue({ id: 901 });
    const file = new File(["brochure"], "fictional-long-supplier-brochure.pdf", { type: "application/pdf" });
    await upload("Upload supplier attachment", file);
    expect(state.mutations.uploadAttachment).toHaveBeenCalledWith({ supplierId: existing.id, fileBase64: "c3ludGhldGlj", mimeType: "application/pdf", fileName: file.name, fileSize: file.size });
    await act(async () => state.callbacks.uploadAttachment.onSuccess({ id: 901 }));
    expect(state.refetch).toHaveBeenCalledTimes(1);
    await click(button("Save Changes"));
    expect(state.mutations.update).toHaveBeenCalledWith({ id: existing.id, ...originalPayload(existing), travelTypes: existing.travelTypes, imageUrl: "https://assets.example.test/supplier.webp" });
  });

  it("renders attachment metadata with accessible deletion and guards repeat deletion", async () => {
    state.attachments = [{ id: 901, fileName: "Fictional very long supplier brochure.pdf", fileUrl: "https://assets.example.test/brochure.pdf", fileKey: null, fileSize: 2048 }];
    await mount(supplier());
    const link = document.querySelector<HTMLAnchorElement>('a[href="https://assets.example.test/brochure.pdf"]')!;
    expect(link.textContent).toBe(state.attachments[0].fileName);
    expect(document.body.textContent).toContain("2.0 KB");
    const deletion = document.querySelector<HTMLButtonElement>('button[aria-label="Delete attachment Fictional very long supplier brochure.pdf"]')!;
    await act(async () => { deletion.click(); deletion.click(); });
    expect(state.mutations.deleteAttachment).toHaveBeenCalledTimes(1);
    expect(state.mutations.deleteAttachment).toHaveBeenCalledWith({ id: 901 });
    expect(button("Save Changes").disabled).toBe(true);
    await dismiss("Escape");
    expect(state.onClose).not.toHaveBeenCalled();
    await act(async () => state.callbacks.deleteAttachment.onSuccess());
    expect(state.refetch).toHaveBeenCalledTimes(1);
    expect(button("Save Changes").disabled).toBe(false);
  });

  it("treats new logo as dirty draft, uploads only after creation and waits before closing", async () => {
    // Retain this case identity, but assert baseline preservation rather than a new post-create upload.
    await mount(null);
    await upload("Upload supplier logo", new File(["logo"], "fictional-logo.png", { type: "image/png" }));
    expect(state.mutations.uploadLogo).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLImageElement>('img[alt="Logo preview"]')?.src).toBe("blob:fictional-supplier-logo");
    await dismiss("Cancel");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(state.onClose).not.toHaveBeenCalled();
    await fill(input("supplier-name"), "New fictional supplier");
    await fill(input("supplier-commission"), "14.5%");
    await click(button("Create Supplier"));
    const createdPayload = state.mutations.create.mock.calls[0][0];
    const expectedOriginal = Object.fromEntries(Object.keys(originalPayload(supplier())).map(key => [key, undefined]));
    Object.assign(expectedOriginal, {
      name: "New fictional supplier", commission: "14.5%",
      outOfHoursContactName: null, outOfHoursPhone: null, outOfHoursEmail: null, outOfHoursNotes: null,
      credentialStage: 2, requiresLoginRequest: false, isPreferredPartner: false,
    });
    expect(createdPayload).toEqual({ ...expectedOriginal, travelTypes: null });
    expect(createdPayload).not.toHaveProperty("id");
    expect(createdPayload).not.toHaveProperty("_pendingLogoBase64");
    expect(createdPayload).not.toHaveProperty("_pendingLogoMime");
    expect(createdPayload).not.toHaveProperty("_pendingLogoName");
    expect(button("Close").disabled).toBe(true);
    expect(state.onClose).not.toHaveBeenCalled();
    await act(async () => state.callbacks.create.onSuccess());
    expect(state.mutations.uploadLogo).not.toHaveBeenCalled();
    expect(state.mutations.update).not.toHaveBeenCalled();
    expect(state.onSuccess).toHaveBeenCalledTimes(1);
    expect(state.onClose).toHaveBeenCalledTimes(1);
    expect(state.toastSuccess).toHaveBeenCalledWith("Supplier created");
    expect(input("supplier-name").value).toBe("");
    expect(document.querySelector('img[alt="Logo preview"]')).toBeNull();
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });

  it("does not create another supplier when retrying a post-create logo failure", async () => {
    // Retain this case identity: there must be no post-create logo failure/retry or edit-mode promotion.
    await mount(null);
    await upload("Upload supplier logo", new File(["logo"], "fictional-logo.png", { type: "image/png" }));
    await fill(input("supplier-name"), "Created fictional supplier");
    state.mutations.uploadLogo.mockRejectedValueOnce(new Error("Synthetic logo failure"));
    await click(button("Create Supplier"));
    await act(async () => state.callbacks.create.onSuccess({ id: 903 }));
    await act(async () => state.callbacks.create.onSuccess({ id: 903 }));
    expect(state.mutations.create).toHaveBeenCalledTimes(1);
    expect(state.mutations.uploadLogo).not.toHaveBeenCalled();
    expect(state.mutations.update).not.toHaveBeenCalled();
    expect(state.toastError).not.toHaveBeenCalled();
    expect(state.toastSuccess).toHaveBeenCalledTimes(1);
    expect(state.onSuccess).toHaveBeenCalledTimes(1);
    expect(state.onClose).toHaveBeenCalledTimes(1);
    expect(input("supplier-name").value).toBe("");
    await mount(null, false);
    await mount(null);
    await fill(input("supplier-name"), "Fresh fictional supplier");
    await click(button("Create Supplier"));
    expect(state.mutations.create).toHaveBeenCalledTimes(2);
    expect(state.mutations.create.mock.calls[1][0]).not.toHaveProperty("id");
    expect(state.mutations.create.mock.calls[1][0].name).toBe("Fresh fictional supplier");
    expect(state.mutations.create.mock.calls[1][0].commission).toBeUndefined();
    expect(state.mutations.update).not.toHaveBeenCalled();
    expect(state.mutations.uploadLogo).not.toHaveBeenCalled();
  });
});
