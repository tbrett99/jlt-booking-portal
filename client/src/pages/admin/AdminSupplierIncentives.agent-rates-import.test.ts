// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Render the real admin workspace, import panel, shared OfferForm and ownership
// hooks. Only external authentication and RPC transport boundaries are doubled.
const remote = vi.hoisted(() => ({
  user: null as any,
  fresh: null as any,
  prepare: vi.fn(),
  import: vi.fn(),
  overview: vi.fn(),
  auth: vi.fn(),
  suppliers: vi.fn(),
  supplier: vi.fn(),
  save: vi.fn(),
  ai: vi.fn(),
  forbidden: vi.fn(),
  options: {} as Record<string, any>,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: remote.user, loading: false, error: null }),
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
              supplierIncentives: { adminOverview: { query: remote.overview } },
              suppliers: {
                list: { query: remote.suppliers },
                get: { query: remote.supplier },
              },
            },
          });
        if (key === "useMutation")
          return (options: any) => {
            remote.options[path] = options;
            const mutateAsync =
              (
                {
                  "supplierIncentives.prepareAgentRatesImport": remote.prepare,
                  "supplierIncentives.importAgentRates": remote.import,
                  "supplierIncentives.save": remote.save,
                  "supplierIncentives.prepareDrafts": remote.ai,
                } as Record<string, any>
              )[path] ?? remote.forbidden;
            return { mutateAsync, mutate: mutateAsync, isPending: false };
          };
        if (key === "useQuery")
          return () => ({ data: undefined, isLoading: false, error: null });
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});

import AdminSupplierIncentives from "./AdminSupplierIncentives";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import { emptyOffer } from "@/components/supplier-incentives/model";
import type { AgentRateImportPreparation } from "@shared/agent-rates-import";

let host: HTMLDivElement;
let root: Root;
function human(id = 41) {
  return {
    id,
    openId: `admin-${id}`,
    role: "admin",
    portalStatus: "active",
    isActive: true,
    readOnly: false,
    mustChangePassword: false,
  };
}
function preparation(count = 3): AgentRateImportPreparation {
  return {
    revision: 4,
    sourceLabel: "Synthetic private source",
    omitted: 1,
    suppliers: [
      {
        id: 723,
        name: "Synthetic active supplier",
        website: "https://supplier.example.test",
      },
    ],
    rows: Array.from({ length: count }, (_, index) => ({
      sourceKey: (index + 1).toString(16).padStart(64, "0"),
      rowNumber: index + 2,
      company: `Provider ${index + 1}`,
      offer: {
        ...emptyOffer(),
        sourceType: "external_provider",
        supplierId: null,
        supplierName: `Provider ${index + 1}`,
        offerType: "agent_rate",
        title: `Programme ${index + 1}`,
        details: "Synthetic source benefit",
        eligibility: "Qualifying agents only",
        accessInstructions: "Check confirmed supplier access",
        accessUrl: "https://provider.example.test",
        rateCategory: "attractions",
      },
      warnings: ["Source eligibility needs review"],
      suggestions: [
        { id: 723, name: "Synthetic active supplier", reason: "exact_name" },
      ],
    })),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function render(locked = false) {
  await act(async () =>
    root.render(
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: remote.user } },
        React.createElement(AdminSupplierIncentives)
      )
    )
  );
}
function button(label: string) {
  const node = Array.from(
    host.querySelectorAll<HTMLButtonElement>("button")
  ).find(item => item.textContent?.trim() === label);
  expect(node, `button ${label}`).toBeTruthy();
  return node!;
}
async function openEntries() {
  const disclosure = Array.from(host.querySelectorAll("details")).find(item =>
    item.querySelector("summary")?.textContent?.includes("View / edit entries")
  );
  expect(disclosure).toBeTruthy();
  if (!disclosure!.open)
    await act(async () => disclosure!.querySelector("summary")!.click());
}
async function click(label: string) {
  if (label.startsWith("Edit row ")) await openEntries();
  await act(async () => button(label).click());
}
async function fill(selector: string, value: string) {
  const input = host.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(selector)!;
  expect(input, selector).toBeTruthy();
  await act(async () => {
    const prototype =
      input.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : input.tagName === "SELECT"
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(
      new Event(input.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      })
    );
  });
}
async function chooseRows(...numbers: number[]) {
  await openEntries();
  for (const input of host.querySelectorAll<HTMLInputElement>(
    'input[aria-label^="Select row "]'
  )) {
    const row = Number(
      input.getAttribute("aria-label")!.match(/^Select row (\d+):/)![1]
    );
    if (!input.disabled && input.checked !== numbers.includes(row)) {
      await act(async () => input.click());
    }
  }
}
function noIndividualReview() {
  expect(
    host.querySelector(
      '[aria-label="Edit selected import row"] input[type="checkbox"]'
    )
  ).toBeNull();
}
const importForm = (suffix: string) =>
  `[aria-label="Edit selected import row"] [id$="${suffix}"]`;
async function openImport() {
  await click("Import agent rates");
}
async function load() {
  await openImport();
  await click("Load supplied list (58 entries)");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", remote.forbidden);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  remote.user = human();
  remote.fresh = human();
  remote.options = {};
  remote.auth.mockImplementation(async () => remote.fresh);
  remote.prepare.mockResolvedValue(preparation());
  remote.overview.mockResolvedValue({ revision: 4, offers: [], history: [] });
  remote.suppliers.mockResolvedValue({
    suppliers: [{ id: 723, name: "Synthetic active supplier", isActive: 1 }],
    page: 1,
    total: 1,
    totalPages: 1,
  });
  remote.supplier.mockResolvedValue({
    id: 723,
    name: "Synthetic active supplier",
    isActive: 1,
  });
  remote.ai.mockResolvedValue({
    drafts: [
      {
        offer: { ...preparation().rows[0].offer, sourceType: "hotel_group" },
        warnings: [],
      },
    ],
    warnings: [],
  });
  remote.import.mockImplementation(async input => ({
    revision: input.expectedRevision + input.entries.length,
    offers: input.entries.map((entry: any, index: number) => ({
      ...entry.offer,
      importSourceKey: entry.sourceKey,
      id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      createdAt: "2026-12-23T12:00:00Z",
      updatedAt: "2026-12-23T12:00:00Z",
    })),
  }));
  remote.save.mockImplementation(async input => ({
    revision: 5,
    offer: {
      ...input.offer,
      id: "10000000-0000-4000-8000-000000000001",
      createdAt: "2026-12-23T12:00:00Z",
      updatedAt: "2026-12-23T12:00:00Z",
    },
  }));
  window.history.replaceState({}, "", "/admin/supplier-incentives");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(remote.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("admin agent-rate spreadsheet review", () => {
  it("does not adopt a late preparation after the real workspace unmounts", async () => {
    await render();
    await openImport();
    const wait = deferred<AgentRateImportPreparation>();
    remote.prepare.mockReturnValueOnce(wait.promise);
    await click("Load supplied list (58 entries)");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () =>
      wait.resolve({
        ...preparation(),
        sourceLabel: "UNMOUNTED PRIVATE SOURCE",
      })
    );
    await render();
    await openImport();
    expect(host.textContent).not.toContain("UNMOUNTED PRIVATE SOURCE");
    expect(
      host.querySelector('[aria-label="Agent rate proposals"]')
    ).toBeNull();
    expect(remote.import).not.toHaveBeenCalled();
  });
  it("does not publish a batch until required eligibility is complete", async () => {
    const source = preparation();
    source.rows[0].offer.eligibility = "";
    remote.prepare.mockResolvedValueOnce(source);
    await render();
    await load();
    await click("Edit row 2");
    await chooseRows(2);
    noIndividualReview();
    await click("Publish batch (1)");
    expect(remote.import).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "Publishing requires details, eligibility and access instructions"
    );
    await click("Save as private drafts (1)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.import.mock.calls[0][0].entries[0].offer.status).toBe(
      "draft"
    );
  });
  it("retains the uncertain write barrier when fresh reconciliation is cancelled", async () => {
    remote.import.mockRejectedValueOnce(new Error("unknown outcome"));
    await render();
    await load();
    await chooseRows(2);
    await click("Save as private drafts (1)");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click("Reconcile saved imports (keep edits)");
    expect(button("Save as private drafts (1)").disabled).toBe(true);
    expect(remote.import).toHaveBeenCalledTimes(1);
  });
  it("prepares a selected CSV through the exact upload transport without an attachment or catalogue write", async () => {
    await render();
    await openImport();
    const file = new File(
      [
        "Hotel Group / Company,Website,Action,Agent Rates\nSynthetic,https://example.test,Contact,Source benefit",
      ],
      "synthetic-rates.csv",
      { type: "text/csv" }
    );
    const input = host.querySelector<HTMLInputElement>("#agent-rates-file")!;
    await act(async () => {
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [file],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(remote.prepare).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "Hotel Group / Company | Website | Action | Agent Rates"
    );
    await click("Prepare spreadsheet proposals");
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(remote.prepare.mock.calls[0][0]).toEqual({
      source: "upload",
      file: { fileName: "synthetic-rates.csv", base64: expect.any(String) },
    });
    expect(atob(remote.prepare.mock.calls[0][0].file.base64)).toContain(
      "Source benefit"
    );
    expect(remote.import).not.toHaveBeenCalled();
    expect(remote.save).not.toHaveBeenCalled();
  });
  it("rejects unsupported or oversized local selections before preparation", async () => {
    await render();
    await openImport();
    const input = host.querySelector<HTMLInputElement>("#agent-rates-file")!;
    for (const file of [
      new File(["x"], "active.html"),
      new File([new Uint8Array(2 * 1024 * 1024 + 1)], "oversized.xlsx"),
    ]) {
      await act(async () => {
        Object.defineProperty(input, "files", {
          configurable: true,
          value: [file],
        });
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(button("Prepare spreadsheet proposals").disabled).toBe(true);
    }
    expect(host.textContent).toContain("at most 2 MiB");
    expect(remote.prepare).not.toHaveBeenCalled();
  });
  it("keeps edits when replacement preparation fails and restores the prepared clean provider after a match", async () => {
    const source = preparation();
    source.rows[0].company =
      "Provider 1 [Long brand annotation retained only in source details]";
    remote.prepare.mockResolvedValueOnce(source);
    await render();
    await load();
    await click("Edit row 2");
    await fill("#agent-rates-match", "723");
    await fill("#agent-rates-match", "external");
    expect(
      (host.querySelector(importForm("offer-group-name")) as HTMLInputElement)
        .value
    ).toBe("Provider 1");
    await fill(importForm("offer-title"), "Keep despite failed read");
    remote.prepare.mockRejectedValueOnce(
      new Error("supplier projection unavailable")
    );
    await click("Load supplied list (58 entries)");
    expect(
      (host.querySelector(importForm("offer-title")) as HTMLInputElement).value
    ).toBe("Keep despite failed read");
    expect(host.textContent).toContain(
      "existing file, proposals and edits are kept"
    );
  });
  it("does not prepare or write on opening; bounds 58 rows and renders one shared editor only", async () => {
    remote.prepare.mockResolvedValue(preparation(58));
    await render();
    await openImport();
    expect(remote.prepare).not.toHaveBeenCalled();
    expect(remote.import).not.toHaveBeenCalled();
    await click("Load supplied list (58 entries)");
    expect(remote.prepare).toHaveBeenCalledWith({ source: "supplied" });
    expect(
      remote.options["supplierIncentives.prepareAgentRatesImport"]
    ).toEqual({ retry: false });
    expect(remote.options["supplierIncentives.importAgentRates"]).toEqual({
      retry: false,
    });
    expect(
      host.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    expect(
      host.querySelector('[aria-label="Edit selected import row"]')
    ).toBeNull();
    expect(host.textContent).toContain("58 proposals");
    expect(host.textContent).toContain("1 omitted");
    await click("Edit row 2");
    expect(
      host.querySelectorAll('[aria-label="Edit selected import row"]')
    ).toHaveLength(1);
    expect(
      (host.querySelector(importForm("offer-source")) as HTMLSelectElement)
        .value
    ).toBe("external_provider");
    expect(
      (host.querySelector("#agent-rates-match") as HTMLSelectElement).value
    ).toBe("external");
    expect(host.textContent).toContain("explicit choice required");
    expect(remote.supplier).not.toHaveBeenCalled();
    await click("Next import rows");
    expect(host.textContent).toContain("Page 2 of 8");
    expect(remote.import).not.toHaveBeenCalled();
    expect(remote.save).not.toHaveBeenCalled();
  });
  it("links suggestions only after explicit choice and preserves shared form edits without individual review", async () => {
    await render();
    await load();
    await click("Edit row 2");
    noIndividualReview();
    await fill("#agent-rates-match", "723");
    expect(
      (host.querySelector(importForm("offer-source")) as HTMLSelectElement)
        .value
    ).toBe("supplier");
    expect(remote.suppliers).not.toHaveBeenCalled();
    expect(remote.supplier).not.toHaveBeenCalled();
    noIndividualReview();
    await fill("#agent-rates-match", "external");
    noIndividualReview();
    await fill(importForm("offer-title"), "Local edited programme");
    noIndividualReview();
    await chooseRows(2);
    expect(button("Publish batch (1)").disabled).toBe(false);
    await click("Save as private drafts (1)");
    expect(remote.import.mock.calls[0][0].entries[0]).toMatchObject({
      offer: {
        title: "Local edited programme",
        supplierId: null,
        sourceType: "external_provider",
        status: "draft",
        rateCategory: "attractions",
      },
    });
  });
  it("uses batch publication confirmation and preserves eligibility/category/access edits", async () => {
    await render();
    await load();
    await chooseRows(2, 3);
    await click("Edit row 2");
    await fill(importForm("offer-eligibility"), "Reviewed qualification");
    await fill(importForm("offer-instructions"), "Reviewed access");
    await fill(importForm("offer-category"), "rail");
    noIndividualReview();
    expect(button("Publish batch (2)").disabled).toBe(false);
    await click("Edit row 3");
    noIndividualReview();
    await click("Publish batch (2)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    const input = remote.import.mock.calls[0][0];
    expect(input.expectedRevision).toBe(4);
    expect(input.entries).toHaveLength(2);
    expect(input.batchPublicationConfirmed).toBe(true);
    expect(
      input.entries.every(
        (entry: any) =>
          !("reviewed" in entry) && entry.offer.status === "published"
      )
    ).toBe(true);
    expect(input.entries[0].offer).toMatchObject({
      eligibility: "Reviewed qualification",
      accessInstructions: "Reviewed access",
      rateCategory: "rail",
    });
    expect(host.textContent).toContain(
      "2 agent rates saved as published offers"
    );
    expect(remote.overview.mock.calls.length).toBeGreaterThan(1);
  });
  it("excludes duplicate rows from selection and requests", async () => {
    const source = preparation();
    source.rows[0].duplicateOfferId = "saved-id";
    remote.prepare.mockResolvedValue(source);
    await render();
    await load();
    await openEntries();
    expect(
      host.querySelector<HTMLInputElement>(
        'input[aria-label^="Select row 2:"]'
      )!.disabled
    ).toBe(true);
    await chooseRows(3);
    await click("Save as private drafts (1)");
    expect(
      remote.import.mock.calls[0][0].entries.map(
        (entry: any) => entry.sourceKey
      )
    ).toEqual([source.rows[1].sourceKey]);
  });
  it("excludes repeated source keys within a spreadsheet before selection", async () => {
    const source = preparation();
    source.rows.push({ ...source.rows[0], rowNumber: 9 });
    remote.prepare.mockResolvedValue(source);
    await render();
    await load();
    expect(
      host.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(3);
    expect(host.textContent).toContain("2 omitted");
    await chooseRows(2);
    await click("Save as private drafts (1)");
    expect(remote.import.mock.calls[0][0].entries).toHaveLength(1);
  });
  it.each(["CONFLICT", "TIMEOUT", undefined])(
    "retains edits after %s and reads fresh saved state before explicit repeat",
    async code => {
      remote.import.mockRejectedValueOnce(
        code ? { data: { code } } : new Error("transport interrupted")
      );
      await render();
      await load();
      await click("Edit row 2");
      await fill(importForm("offer-title"), "Retained local programme");
      await chooseRows(2);
      await click("Save as private drafts (1)");
      expect(button("Save as private drafts (1)").disabled).toBe(true);
      expect(
        button("Load supplied list (58 entries)").closest("fieldset")!.disabled
      ).toBe(true);
      expect(
        (host.querySelector(importForm("offer-title")) as HTMLInputElement)
          .value
      ).toBe("Retained local programme");
      const read = deferred<any>();
      remote.overview.mockReturnValueOnce(read.promise);
      await click("Reconcile saved imports (keep edits)");
      expect(remote.import).toHaveBeenCalledTimes(1);
      expect(button("Save as private drafts (1)").disabled).toBe(true);
      await act(async () =>
        read.resolve({ revision: 8, offers: [], history: [] })
      );
      expect(remote.import).toHaveBeenCalledTimes(1);
      await click("Save as private drafts (1)");
      expect(remote.import.mock.calls[1][0]).toMatchObject({
        expectedRevision: 8,
        entries: [{ offer: { title: "Retained local programme" } }],
      });
    }
  );
  it("reconciles already committed rows without repeating an uncertain write", async () => {
    remote.import.mockRejectedValueOnce(new Error("unknown outcome"));
    await render();
    await load();
    await chooseRows(2);
    await click("Save as private drafts (1)");
    remote.overview.mockResolvedValueOnce({
      revision: 5,
      offers: [
        {
          ...preparation().rows[0].offer,
          id: "saved-id",
          importSourceKey: preparation().rows[0].sourceKey,
        },
      ],
      history: [],
    });
    await click("Reconcile saved imports (keep edits)");
    expect(button("Save as private drafts (0)").disabled).toBe(true);
    expect(
      host.querySelector<HTMLInputElement>(
        'input[aria-label^="Select row 2:"]'
      )!.disabled
    ).toBe(true);
    expect(remote.import).toHaveBeenCalledTimes(1);
  });
  it("keeps uncertainty blocked if reconciliation read fails", async () => {
    remote.import.mockRejectedValueOnce(new Error("unknown"));
    await render();
    await load();
    await chooseRows(2);
    await click("Save as private drafts (1)");
    remote.overview.mockRejectedValueOnce(new Error("read unavailable"));
    await click("Reconcile saved imports (keep edits)");
    expect(button("Save as private drafts (1)").disabled).toBe(true);
    expect(host.textContent).toContain("Reconciliation is still required");
    expect(remote.import).toHaveBeenCalledTimes(1);
  });
  it("retains import, original editor and AI source across toggles without field-ID collisions", async () => {
    await render();
    await click("Prepare from supplier material");
    await fill("#prepare-offer-source", "hotel_group");
    await fill("#prepare-offer-group", "Synthetic hotel group");
    await fill("#prepare-offer-text", "Retained private AI source material");
    await click("Prepare drafts");
    expect(button("Review proposal 1")).toBeTruthy();
    await click("Create offer");
    await fill("#admin-offer-title", "Original editor draft");
    await load();
    await click("Edit row 2");
    await fill(importForm("offer-title"), "Private import draft");
    const ids = Array.from(host.querySelectorAll<HTMLElement>("[id]")).map(
      node => node.id
    );
    expect(new Set(ids).size).toBe(ids.length);
    await click("Hide import (keep proposals)");
    await openImport();
    expect(
      (host.querySelector("#admin-offer-title") as HTMLInputElement).value
    ).toBe("Original editor draft");
    expect(
      (host.querySelector(importForm("offer-title")) as HTMLInputElement).value
    ).toBe("Private import draft");
    await click("Back to prepared proposals");
    expect(
      (host.querySelector("#prepare-offer-text") as HTMLTextAreaElement).value
    ).toBe("Retained private AI source material");
    expect(button("Review proposal 1")).toBeTruthy();
    expect(remote.import).not.toHaveBeenCalled();
    expect(remote.save).not.toHaveBeenCalled();
  });
  it("blocks duplicate writes and the original editor while an import owns the shared lock", async () => {
    await render();
    await load();
    await chooseRows(2);
    const wait = deferred<any>();
    remote.import.mockReturnValueOnce(wait.promise);
    await act(async () => {
      button("Save as private drafts (1)").click();
      button("Save as private drafts (1)").click();
    });
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(button("Create offer").disabled).toBe(true);
    await act(async () => wait.resolve({ revision: 5, offers: [] }));
  });
  it("checks fresh auth before preparation and durable mutation", async () => {
    await render();
    await openImport();
    remote.fresh = human(99);
    await click("Load supplied list (58 entries)");
    expect(remote.prepare).not.toHaveBeenCalled();
    expect(remote.import).not.toHaveBeenCalled();
    remote.fresh = human();
    await click("Load supplied list (58 entries)");
    await chooseRows(2);
    remote.fresh = { ...human(), readOnly: true };
    await click("Save as private drafts (1)");
    expect(remote.import).not.toHaveBeenCalled();
    expect(host.textContent).toContain("local proposals are kept");
  });
  it("hides same-account proposals while locked, retains edits, and rejects late read results across unlock", async () => {
    await render();
    await load();
    await click("Edit row 2");
    await fill(importForm("offer-title"), "Kept on lock");
    await render(true);
    expect(host.textContent).not.toContain("Kept on lock");
    await render(false);
    expect(
      (host.querySelector(importForm("offer-title")) as HTMLInputElement).value
    ).toBe("Kept on lock");
    const wait = deferred<AgentRateImportPreparation>();
    remote.prepare.mockReturnValueOnce(wait.promise);
    await click("Load supplied list (58 entries)");
    await render(true);
    await render(false);
    await act(async () =>
      wait.resolve({ ...preparation(), sourceLabel: "LATE PRIVATE RESULT" })
    );
    expect(host.textContent).not.toContain("LATE PRIVATE RESULT");
    expect(
      (host.querySelector(importForm("offer-title")) as HTMLInputElement).value
    ).toBe("Kept on lock");
  });
  it("makes a submitted write uncertain after lock even if it later resolves successfully", async () => {
    await render();
    await load();
    await chooseRows(2);
    const wait = deferred<any>();
    remote.import.mockReturnValueOnce(wait.promise);
    await click("Save as private drafts (1)");
    await render(true);
    await render(false);
    await act(async () => wait.resolve({ revision: 5, offers: [] }));
    expect(host.textContent).toContain("outcome is unconfirmed");
    expect(button("Save as private drafts (1)").disabled).toBe(true);
  });
  it("drops private drafts after account change and ignores late responses after unmount", async () => {
    await render();
    await load();
    await click("Edit row 2");
    const wait = deferred<AgentRateImportPreparation>();
    remote.prepare.mockReturnValueOnce(wait.promise);
    await click("Load supplied list (58 entries)");
    remote.user = human(99);
    remote.fresh = human(99);
    await render();
    await act(async () =>
      wait.resolve({
        ...preparation(),
        sourceLabel: "PREVIOUS ACCOUNT PRIVATE",
      })
    );
    expect(host.textContent).not.toContain("Synthetic private source");
    expect(host.textContent).not.toContain("PREVIOUS ACCOUNT PRIVATE");
    await openImport();
    expect(
      host.querySelector('[aria-label="Agent rate proposals"]')
    ).toBeNull();
  });
  it("warns on browser unload when local proposals exist, including while import is hidden", async () => {
    await render();
    await load();
    await click("Hide import (keep proposals)");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(remote.import).not.toHaveBeenCalled();
  });
  it("confirms before replacing local proposals and preserves them when replacement is cancelled", async () => {
    await render();
    await load();
    await click("Edit row 2");
    await fill(importForm("offer-title"), "Do not replace");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click("Load supplied list (58 entries)");
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(
      (host.querySelector(importForm("offer-title")) as HTMLInputElement).value
    ).toBe("Do not replace");
  });
});
