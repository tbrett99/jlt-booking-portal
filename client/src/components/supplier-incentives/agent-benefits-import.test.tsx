// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The workspace, auth/actor/session hooks, import panel and OfferForm stay real.
// Only the external tRPC boundary is doubled; unexpected operations fail closed.
const remote = vi.hoisted(() => ({
  user: null as any,
  fresh: null as any,
  auth: vi.fn(),
  prepare: vi.fn(),
  import: vi.fn(),
  overview: vi.fn(),
  save: vi.fn(),
  forbidden: vi.fn(() => {
    throw new Error("Unexpected external operation");
  }),
  options: {} as Record<string, unknown>,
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
            },
          });
        if (key === "useQuery")
          return () => {
            if (path !== "auth.me") return remote.forbidden();
            return { data: remote.user, isLoading: false, error: null };
          };
        if (key === "useMutation")
          return (options: unknown) => {
            remote.options[path] = options;
            const mutateAsync =
              (
                {
                  "supplierIncentives.prepareAgentRatesImport": remote.prepare,
                  "supplierIncentives.importAgentRates": remote.import,
                  "supplierIncentives.save": remote.save,
                } as Record<string, any>
              )[path] ?? remote.forbidden;
            return { mutateAsync, isPending: false, error: null };
          };
        return proxy([...parts, key]);
      },
    });
  return { trpc: proxy() };
});

import AdminSupplierIncentives from "@/pages/admin/AdminSupplierIncentives";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import type { AgentRateImportPreparation } from "@shared/agent-rates-import";
import { supplierIncentiveInputSchema } from "@shared/supplier-incentives";
import { emptyOffer } from "./model";

const BENEFITS = "Supplier benefits spreadsheet (63 entries)";
const SUPPLIED = "Original agent rate spreadsheet (58 entries)";
const FALLBACK =
  "Import preparation could not be completed. Your existing file, proposals and edits are kept. Nothing was saved or published.";
const HEADERS = [
  "Category",
  "Supplier",
  "Programme_or_Benefit",
  "Programme_Status",
  "Benefit_Type",
  "What_Agents_Get",
  "How_to_Qualify",
  "How_to_Claim_or_Use",
  "Accreditation_or_Eligibility",
  "UK_Agency_Relevance",
  "Expiry_or_Review_Point",
  "Source_URL",
  "Source_Quality",
  "Last_Checked",
  "Notes",
];
const PRIVATE_ERROR =
  "SQL password=secret filecell=PRIVATE SOURCE credential=hidden";
function human(id = 41) {
  return {
    id,
    openId: `benefits-admin-${id}`,
    role: "admin",
    portalStatus: "active",
    isActive: true,
    readOnly: false,
    mustChangePassword: false,
  };
}
function preparation(count = 2): AgentRateImportPreparation {
  return {
    revision: 7,
    sourceLabel: "Synthetic benefits source",
    omitted: 0,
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
      company: `Synthetic provider ${index + 1}`,
      offer: {
        ...emptyOffer(),
        sourceType: "external_provider",
        supplierId: null,
        supplierName: `Synthetic provider ${index + 1}`,
        offerType: index % 2 ? "agent_rate" : "incentive",
        title: `Synthetic programme ${index + 1}`,
        details:
          "Reward points only. Source reference: https://evidence.example.test. Supplied last checked: 2026-12-23; not independently verified.",
        eligibility:
          "Confirm accreditation and UK agency eligibility; not guaranteed.",
        accessInstructions:
          "Check the actual access route and campaign conditions.",
        accessUrl: null,
        bookingCode: "SYNTHETIC-PROTECTED-CODE",
        lastChecked: "2026-12-23",
      },
      warnings: [
        "Confirm the actual booking/access route; source claims are not independently verified.",
      ],
      suggestions: [
        { id: 723, name: "Synthetic active supplier", reason: "same_domain" },
      ],
    })),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
let host: HTMLDivElement;
let root: Root;
async function render(locked = false) {
  await act(async () =>
    root.render(
      <PortalSessionContext.Provider
        value={{ locked, retainedUser: remote.user }}
      >
        <AdminSupplierIncentives />
      </PortalSessionContext.Provider>
    )
  );
}
const text = () => document.body.textContent ?? "";
function node<T extends Element = HTMLInputElement>(selector: string): T {
  const value = document.body.querySelector<T>(selector);
  expect(value, selector).toBeTruthy();
  return value!;
}
function button(label: string) {
  const value = Array.from(document.body.querySelectorAll("button")).find(
    item => item.textContent?.trim() === label
  );
  expect(value, label).toBeTruthy();
  return value!;
}
async function openEntries() {
  const disclosure = Array.from(document.body.querySelectorAll("details")).find(
    item =>
      item
        .querySelector("summary")
        ?.textContent?.includes("View / edit entries")
  );
  expect(disclosure).toBeTruthy();
  if (!disclosure!.open)
    await act(async () => disclosure!.querySelector("summary")!.click());
}
async function click(label: string) {
  if (
    label === "Original agent rate spreadsheet (58 entries)" ||
    label === "Supplier benefits spreadsheet (63 entries)" ||
    label === "Prepare uploaded spreadsheet"
  ) {
    const source =
      document.body.querySelector<HTMLFieldSetElement>("fieldset[hidden]");
    const change = Array.from(document.body.querySelectorAll("button")).find(
      item => item.textContent?.trim() === "Change spreadsheet"
    );
    if (source && change && !change.disabled)
      await act(async () => change.click());
  }
  if (label.startsWith("Edit row ")) await openEntries();
  await act(async () => button(label).click());
}
async function fill(selector: string, value: string) {
  const input = node<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(selector);
  await act(async () => {
    const prototype =
      input.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : input.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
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
const form = (suffix: string) => `#agent-rates-import-offer-${suffix}`;
async function openAndLoad() {
  await render();
  await click("Import spreadsheet");
  await click(BENEFITS);
}
async function selectFile() {
  const file = new File(
    [
      `${HEADERS.join(",")}\nSynthetic,Provider,Programme,Ongoing,Points,Reward,Qualify,Contact,Check,Uncertain,Review,https://evidence.example.test,Supplied,2026-12-23,Notes`,
    ],
    "synthetic-benefits.csv",
    { type: "text/csv" }
  );
  const input = node<HTMLInputElement>("#agent-rates-file");
  await act(async () => {
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return file;
}
async function chooseRows(...numbers: number[]) {
  await openEntries();
  for (const input of Array.from(
    document.body.querySelectorAll<HTMLInputElement>(
      'input[aria-label^="Select row "]'
    )
  )) {
    const row = Number(
      input.getAttribute("aria-label")!.match(/^Select row (\d+):/)![1]
    );
    if (!input.disabled && input.checked !== numbers.includes(row)) {
      await act(async () => input.click());
    }
  }
}
function noWrites() {
  expect(remote.import).not.toHaveBeenCalled();
  expect(remote.save).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", remote.forbidden);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  remote.user = human();
  remote.fresh = human();
  remote.options = {};
  remote.auth.mockImplementation(async () => remote.fresh);
  remote.prepare.mockResolvedValue(preparation());
  remote.overview.mockResolvedValue({ revision: 7, offers: [], history: [] });
  const saved = (input: any) => ({
    ...input,
    id: "10000000-0000-4000-8000-000000000001",
    createdAt: "2026-12-23T12:00:00Z",
    updatedAt: "2026-12-23T12:00:00Z",
  });
  remote.save.mockImplementation(async input => ({
    revision: 8,
    offer: saved(input.offer),
  }));
  remote.import.mockImplementation(async input => ({
    revision: input.expectedRevision + input.entries.length,
    offers: input.entries.map((entry: any) =>
      saved({ ...entry.offer, importSourceKey: entry.sourceKey })
    ),
  }));
  window.history.replaceState({}, "", "/admin/supplier-incentives");
  localStorage.clear();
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

describe("mounted benefits directory preparation", () => {
  it("opens a focused dialog with separate original and benefits sources and prepares only the explicit source", async () => {
    remote.prepare.mockResolvedValueOnce(preparation(63));
    await render();
    expect(button("Import spreadsheet")).toBeTruthy();
    expect(remote.prepare).not.toHaveBeenCalled();
    await click("Import spreadsheet");
    expect(button(SUPPLIED)).toBeTruthy();
    expect(button(BENEFITS)).toBeTruthy();
    expect(remote.prepare).not.toHaveBeenCalled();
    await click(BENEFITS);
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(remote.prepare).toHaveBeenCalledWith({
      source: "benefits",
    });
    expect(remote.auth).toHaveBeenCalledTimes(1);
    expect(
      remote.options["supplierIncentives.prepareAgentRatesImport"]
    ).toEqual({ retry: false });
    expect(remote.options["supplierIncentives.importAgentRates"]).toEqual({
      retry: false,
    });
    expect(text()).toContain("View / edit entries (63)");
    expect(
      document.body.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    expect(
      document.body.querySelector('[aria-label="Edit selected import row"]')
    ).toBeNull();
    expect(localStorage.getItem("manus-runtime-user-info")).not.toContain(
      "Synthetic programme"
    );
    noWrites();
    await click(SUPPLIED);
    expect(remote.prepare).toHaveBeenLastCalledWith({ source: "supplied" });
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("Replace the current import proposals")
    );
    noWrites();
  });

  it("documents the exact 15-column CSV as well as the original four-column XLSX/CSV and keeps the existing upload shape", async () => {
    await render();
    await click("Import spreadsheet");
    const normalized = text().replace(/\s+/g, " ");
    expect(normalized).toContain(
      "Hotel Group / Company | Website | Action | Agent Rates"
    );
    expect(normalized).toContain(HEADERS.join(" | "));
    expect(normalized).toContain("CSV only");
    const file = await selectFile();
    expect(remote.prepare).not.toHaveBeenCalled();
    await click("Prepare uploaded spreadsheet");
    await act(async () => {
      await new Promise(done => setTimeout(done, 50));
    });
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(remote.prepare).toHaveBeenCalledWith({
      source: "upload",
      file: { fileName: file.name, base64: expect.any(String) },
    });
    expect(atob(remote.prepare.mock.calls[0][0].file.base64)).toContain(
      HEADERS.join(",")
    );
    expect(node<HTMLInputElement>("#agent-rates-file").files?.[0]).toBe(file);
    noWrites();
  });

  it.each([
    ["BAD_REQUEST", "supported spreadsheet format"],
    ["PRECONDITION_FAILED", "complete active supplier directory and catalogue"],
    ["UNAUTHORIZED", "full administrator session"],
    ["FORBIDDEN", "full administrator session"],
    ["NOT_FOUND", "current version"],
    ["METHOD_NOT_SUPPORTED", "current version"],
    ["INTERNAL_SERVER_ERROR", "import preparation service"],
    ["UNRECOGNISED_CODE", "Import preparation could not be completed"],
  ])(
    "shows bounded safe %s guidance and keeps file, proposals, selection and edits without retry or refresh",
    async (code, guidance) => {
      await openAndLoad();
      await click("Close — keep proposals");
      await click("Create offer");
      await fill("#admin-offer-title", "Separate unsaved editor draft");
      await click("Import spreadsheet");
      await click("Edit row 2");
      await fill(form("title"), "Retained import edit");
      await chooseRows(2);
      await click("Change spreadsheet");
      const file = await selectFile();
      remote.prepare.mockRejectedValueOnce({
        data: { code },
        message: PRIVATE_ERROR,
      });
      await click(BENEFITS);
      const alert = node('[role="dialog"] [role="alert"]').textContent ?? "";
      expect(alert).toContain(guidance);
      expect(alert).toContain(
        "Your existing file, proposals and edits are kept. Nothing was saved or published."
      );
      expect(alert.length).toBeLessThan(550);
      expect(alert).not.toContain(code);
      expect(text()).not.toContain(PRIVATE_ERROR);
      if (code === "UNRECOGNISED_CODE") expect(alert).toBe(FALLBACK);
      expect(node<HTMLInputElement>(form("title")).value).toBe(
        "Retained import edit"
      );
      expect(node<HTMLInputElement>("#admin-offer-title").value).toBe(
        "Separate unsaved editor draft"
      );
      expect(node<HTMLInputElement>("#agent-rates-file").files?.[0]).toBe(file);
      expect(text()).toContain(`Selected source: ${file.name}`);
      expect(
        node<HTMLInputElement>('input[aria-label^="Select row 2:"]').checked
      ).toBe(true);
      expect(
        document.body.querySelector(
          '[aria-label="Edit selected import row"] input[type="checkbox"]'
        )
      ).toBeNull();
      expect(remote.prepare).toHaveBeenCalledTimes(2);
      expect(remote.overview).toHaveBeenCalledTimes(1);
      await act(async () => {
        await Promise.resolve();
      });
      expect(remote.prepare).toHaveBeenCalledTimes(2);
      noWrites();
    }
  );

  it.each([
    new Error(PRIVATE_ERROR),
    { code: "BAD_REQUEST", message: PRIVATE_ERROR },
    { data: null, message: PRIVATE_ERROR },
  ])(
    "retains the exact fallback for unknown transport shapes without exposing arbitrary messages",
    async error => {
      remote.prepare.mockRejectedValueOnce(error);
      await render();
      await click("Import spreadsheet");
      await click(BENEFITS);
      expect(node('[role="alert"]').textContent).toBe(FALLBACK);
      expect(text()).not.toContain(PRIVATE_ERROR);
      expect(remote.prepare).toHaveBeenCalledTimes(1);
      noWrites();
    }
  );

  it("preserves a selected CSV and import edits after a real file-read/upload preparation rejection", async () => {
    await openAndLoad();
    await click("Edit row 2");
    await fill(form("title"), "Retain on upload rejection");
    const file = await selectFile();
    remote.prepare.mockRejectedValueOnce({
      data: { code: "BAD_REQUEST" },
      message: PRIVATE_ERROR,
    });
    await click("Prepare uploaded spreadsheet");
    await act(async () => {
      await new Promise(done => setTimeout(done, 50));
    });
    expect(remote.prepare).toHaveBeenLastCalledWith({
      source: "upload",
      file: { fileName: file.name, base64: expect.any(String) },
    });
    expect(node('[role="alert"]').textContent).toContain(
      "supported spreadsheet format"
    );
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Retain on upload rejection"
    );
    expect(node<HTMLInputElement>("#agent-rates-file").files?.[0]).toBe(file);
    expect(text()).not.toContain(PRIVATE_ERROR);
    noWrites();
  });

  it("requires replacement confirmation across sources and leaves proposals unchanged on cancel", async () => {
    await openAndLoad();
    await click("Edit row 2");
    await fill(form("title"), "Do not replace");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click(SUPPLIED);
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(node<HTMLInputElement>(form("title")).value).toBe("Do not replace");
    noWrites();
  });

  it("preserves incentive type and protected content through optional unresolved matching, unmatching and draft save", async () => {
    await openAndLoad();
    await click("Edit row 2");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    await fill("#agent-rates-match", "723");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    expect(node<HTMLSelectElement>(form("source")).value).toBe("supplier");
    expect(
      document.body.querySelector(
        '[aria-label="Edit selected import row"] input[type="checkbox"]'
      )
    ).toBeNull();
    await fill("#agent-rates-match", "external");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    expect(node<HTMLInputElement>(form("group-name")).value).toBe(
      "Synthetic provider 1"
    );
    expect(node<HTMLInputElement>(form("code")).value).toBe(
      "SYNTHETIC-PROTECTED-CODE"
    );
    expect(node<HTMLInputElement>(form("website")).value).toBe("");
    await chooseRows(2);
    noWrites();
    await click("Save 1 as drafts");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.import).toHaveBeenCalledWith({
      expectedRevision: 7,
      entries: [
        {
          sourceKey: preparation().rows[0].sourceKey,
          offer: { ...preparation().rows[0].offer, status: "draft" },
        },
      ],
    });
    expect(remote.save).not.toHaveBeenCalled();
    expect(text()).toContain("1 offer saved as private drafts");
  });

  it("publishes selected incentive/rate rows with one batch confirmation and no individual review flags", async () => {
    await openAndLoad();
    expect(button("Publish 2 offers").disabled).toBe(false);
    expect(
      document.body.querySelector('[aria-label="Edit selected import row"]')
    ).toBeNull();
    noWrites();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click("Publish 2 offers");
    noWrites();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    await click("Publish 2 offers");
    expect(remote.import).toHaveBeenCalledTimes(1);
    const input = remote.import.mock.calls[0][0];
    expect(input.batchPublicationConfirmed).toBe(true);
    expect(
      input.entries.map((entry: any) => [
        entry.offer.offerType,
        entry.offer.status,
      ])
    ).toEqual([
      ["incentive", "published"],
      ["agent_rate", "published"],
    ]);
    expect(input.entries.every((entry: any) => !("reviewed" in entry))).toBe(
      true
    );
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining(
        "Supplied eligibility and current conditions have not been independently verified"
      )
    );
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("including upcoming offers")
    );
  });

  it("rechecks fresh administrator authority before preparing the new source", async () => {
    await render();
    await click("Import spreadsheet");
    remote.fresh = human(99);
    await click(BENEFITS);
    expect(remote.prepare).not.toHaveBeenCalled();
    expect(node('[role="alert"]').textContent).toContain(
      "full administrator session"
    );
    noWrites();
  });

  it("rejects a late benefits response across a lock epoch and keeps same-account work", async () => {
    await openAndLoad();
    await click("Edit row 2");
    await fill(form("title"), "Owned incentive draft");
    const wait = deferred<AgentRateImportPreparation>();
    remote.prepare.mockReturnValueOnce(wait.promise);
    await click(BENEFITS);
    await render(true);
    expect(text()).not.toContain("Owned incentive draft");
    await render();
    await act(async () =>
      wait.resolve({ ...preparation(), sourceLabel: "LATE PRIVATE BENEFITS" })
    );
    expect(text()).not.toContain("LATE PRIVATE BENEFITS");
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Owned incentive draft"
    );
    noWrites();
  });

  it("keeps uncertain incentive imports blocked until explicit reconciliation, without automatic retry", async () => {
    remote.import.mockRejectedValueOnce({
      data: { code: "INTERNAL_SERVER_ERROR" },
      message: PRIVATE_ERROR,
    });
    await openAndLoad();
    await chooseRows(2);
    await click("Save 1 as drafts");
    expect(text()).toContain("outcome is unconfirmed");
    expect(button(BENEFITS).closest("fieldset")!.disabled).toBe(true);
    expect(button("Save 1 as drafts").disabled).toBe(true);
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.overview).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain(PRIVATE_ERROR);
    await click("Refresh saved results (keep edits)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(button("Save 1 as drafts").disabled).toBe(false);
  });
});

describe("mounted simple import batch workflow", () => {
  function disclosure(label: string) {
    const result = Array.from(document.body.querySelectorAll("details")).find(
      item => item.querySelector("summary")?.textContent?.trim() === label
    );
    expect(result, label).toBeTruthy();
    return result!;
  }

  it("starts at the saved catalogue and opens an accessible focused source choice without a write", async () => {
    await render();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(node<HTMLElement>('[aria-label="Offer workspace"]').hidden).toBe(
      true
    );
    expect(node('[aria-label="Saved offer catalogue"]')).toBeTruthy();
    expect(text()).not.toContain("Review and explicitly save each offer");
    await click("Import spreadsheet");
    const dialog = node('[role="dialog"]');
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby")!)
        ?.textContent
    ).toBe("Import spreadsheet");
    expect(
      document.getElementById(dialog.getAttribute("aria-describedby")!)
        ?.textContent
    ).toContain("saves nothing");
    expect(
      node<HTMLInputElement>("#agent-rates-file").closest("fieldset")!.hidden
    ).toBe(false);
    expect(disclosure("Spreadsheet format help").open).toBe(false);
    expect(remote.prepare).not.toHaveBeenCalled();
    noWrites();
    await click(BENEFITS);
    expect(
      node<HTMLInputElement>("#agent-rates-file").closest("fieldset")!.hidden
    ).toBe(true);
    expect(
      document.body.querySelector('[aria-label="Import batch summary"]')
        ?.parentElement?.hidden
    ).toBe(false);
    expect(
      Array.from(dialog.querySelectorAll("button")).some(item =>
        item.textContent?.includes("Refresh saved results")
      )
    ).toBe(false);
    expect(text()).not.toContain("Use exact-name matches");
    const actions = Array.from(
      node('[aria-label="Import batch summary"]').querySelectorAll("button")
    );
    expect(actions[0].textContent).toBe("Publish 2 offers");
    expect(actions[1].textContent).toBe("Save 2 as drafts");
    noWrites();
  });

  it("says nothing new to import for an entirely already-saved benefits spreadsheet without a no-op success", async () => {
    const source = preparation(63);
    source.rows.forEach((row, index) => {
      row.duplicateOfferId = `saved-${index}`;
      row.offer.status = index % 2 ? "draft" : "archived";
    });
    remote.prepare.mockResolvedValueOnce(source);
    await openAndLoad();
    const summary = node('[aria-label="Import batch summary"]');
    expect(summary.textContent).toContain("New selected0");
    expect(summary.textContent).toContain("Already saved — excluded63");
    expect(summary.textContent).toContain("Nothing new to import");
    expect(summary.textContent).toContain("Their saved status has not changed");
    expect(summary.textContent).not.toMatch(
      /already live|already published|offers published|saved as private drafts/i
    );
    expect(button("Publish 0 offers").disabled).toBe(true);
    expect(button("Save 0 as drafts").disabled).toBe(true);
    await click("Publish 0 offers");
    await click("Save 0 as drafts");
    noWrites();
    expect(window.confirm).not.toHaveBeenCalled();
    await click("Done");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(node('[aria-label="Saved offer catalogue"]')).toBeTruthy();
  });

  it("treats an empty successful transport response as uncertain rather than publishing a zero-offer success", async () => {
    remote.import.mockResolvedValueOnce({ revision: 7, offers: [] });
    await openAndLoad();
    await click("Publish 2 offers");
    expect(text()).toContain("outcome is unconfirmed");
    expect(
      document.body.querySelector('[aria-label="Import complete"]')
    ).toBeNull();
    expect(button("Publish 2 offers").disabled).toBe(true);
    expect(button("Change spreadsheet").disabled).toBe(true);
    expect(button("Refresh saved results (keep edits)")).toBeTruthy();
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.overview).toHaveBeenCalledTimes(1);
  });

  it("returns Done to the saved catalogue while retaining a separate unsaved editor for explicit continuation", async () => {
    await render();
    await click("Create offer");
    await fill("#admin-offer-title", "Retained independent editor");
    await click("Import spreadsheet");
    await click(BENEFITS);
    await click("Save 2 as drafts");
    expect(node('[aria-label="Import complete"]').textContent).toContain(
      "2 offers saved as private drafts"
    );
    await click("Done");
    expect(node<HTMLElement>('[aria-label="Offer workspace"]').hidden).toBe(
      true
    );
    expect(node<HTMLInputElement>("#admin-offer-title").value).toBe(
      "Retained independent editor"
    );
    await click("Continue editing offer");
    expect(node<HTMLElement>('[aria-label="Offer workspace"]').hidden).toBe(
      false
    );
    expect(node<HTMLInputElement>("#admin-offer-title").value).toBe(
      "Retained independent editor"
    );
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.save).not.toHaveBeenCalled();
  });

  it("default-selects all new entries, excludes duplicates, and puts actions before a collapsed eight-row editor", async () => {
    const source = preparation(63);
    source.rows[0].duplicateOfferId = "already-saved";
    remote.prepare.mockResolvedValueOnce(source);
    await openAndLoad();
    const entries = disclosure("View / edit entries (63)");
    expect(entries.open).toBe(false);
    expect(document.body.querySelector("fieldset[hidden]")).toBeTruthy();
    expect(disclosure("Optional supplier suggestions (62)").open).toBe(false);
    const summary = node('[aria-label="Import batch summary"]');
    expect(
      summary.compareDocumentPosition(entries) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(summary.textContent).toContain("New selected62");
    expect(summary.textContent).toContain("Standalone programmes62");
    expect(summary.textContent).toContain("Matched to Supplier Directory0");
    expect(summary.textContent).toContain("Already saved — excluded1");
    expect(button("Save 62 as drafts").disabled).toBe(false);
    expect(button("Publish 62 offers").disabled).toBe(false);
    expect(
      document.body.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    const selections = Array.from(
      document.body.querySelectorAll<HTMLInputElement>(
        'input[aria-label^="Select row "]'
      )
    );
    expect(selections[0].checked).toBe(false);
    expect(selections[0].disabled).toBe(true);
    expect(
      selections.slice(1).every(item => item.checked && !item.disabled)
    ).toBe(true);
    expect(text()).not.toMatch(
      /Review required|individually reviewed|reviewed ·/
    );
    expect(window.confirm).not.toHaveBeenCalled();
    noWrites();
    await openEntries();
    await click("Next import rows");
    expect(text()).toContain("Page 2 of 8");
    expect(
      document.body.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    expect(
      Array.from(
        document.body.querySelectorAll<HTMLInputElement>(
          'input[aria-label^="Select row "]'
        )
      ).every(item => item.checked)
    ).toBe(true);
    noWrites();
  });

  it("saves the entire default-selected batch privately without confirmation, publication flags or hidden reviewed flags", async () => {
    await openAndLoad();
    expect(disclosure("View / edit entries (2)").open).toBe(false);
    await click("Save 2 as drafts");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(remote.import).toHaveBeenCalledTimes(1);
    const input = remote.import.mock.calls[0][0];
    expect(input).not.toHaveProperty("batchPublicationConfirmed");
    expect(input.entries).toHaveLength(2);
    for (const entry of input.entries) {
      expect(entry).not.toHaveProperty("reviewed");
      expect(entry.offer).toMatchObject({
        status: "draft",
        sourceType: "external_provider",
        supplierId: null,
      });
    }
    expect(text()).toContain("2 offers saved as private drafts");
    expect(
      document.body.querySelector('[aria-label="Import complete"]')
    ).toBeTruthy();
    expect(
      document.body.querySelector('[aria-label="Import batch summary"]')
    ).toBeNull();
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(remote.save).not.toHaveBeenCalled();
  });

  it("publishes 63 external entries with one native confirmation without opening or individually reviewing them", async () => {
    remote.prepare.mockResolvedValueOnce(preparation(63));
    await openAndLoad();
    await click("Publish 63 offers");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(remote.import).toHaveBeenCalledTimes(1);
    const input = remote.import.mock.calls[0][0];
    expect(input.batchPublicationConfirmed).toBe(true);
    expect(input.entries).toHaveLength(63);
    expect(
      new Set(input.entries.map((entry: any) => entry.sourceKey)).size
    ).toBe(63);
    expect(
      input.entries.every(
        (entry: any) =>
          !("reviewed" in entry) &&
          entry.offer.status === "published" &&
          entry.offer.supplierId === null
      )
    ).toBe(true);
    expect(
      document.body.querySelector('[aria-label="Import complete"]')
    ).toBeTruthy();
    expect(
      document.body.querySelector('[aria-label="Edit selected import row"]')
    ).toBeNull();
  });

  it("preserves reliable server supplier links, source metadata and codes without an exact-match button", async () => {
    const source = preparation(3);
    source.rows[0].company = "G Adventures";
    source.rows[0].offer = {
      ...source.rows[0].offer,
      sourceType: "supplier",
      supplierId: 723,
      supplierName: "G Adventures",
      directory: {
        provider: "GAdventures",
        programme: "Source programme",
        category: "Reward",
        programmeStatus: "Ongoing",
        benefitType: "Points",
        qualification: "Supplied qualification",
        ukRelevance: "Uncertain UK eligibility",
        reviewPoint: "Check current campaign",
        sourceUrl: "https://evidence.example.test",
        sourceQuality: "Source supplied",
        notes: "Retain these notes",
      },
    };
    source.suppliers[0].name = "G Adventures";
    source.rows[2].duplicateOfferId = "already-saved";
    remote.prepare.mockResolvedValueOnce(source);
    await openAndLoad();
    const summary = node('[aria-label="Import batch summary"]');
    expect(summary.textContent).toContain("Matched to Supplier Directory1");
    expect(summary.textContent).toContain("Standalone programmes1");
    expect(text()).not.toContain("Use exact-name matches");
    expect(text()).not.toContain("Not directly contracted");
    noWrites();
    await click("Publish 2 offers");
    const entries = remote.import.mock.calls[0][0].entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      sourceKey: source.rows[0].sourceKey,
      offer: { ...source.rows[0].offer, status: "published" },
    });
    expect(entries[1].offer.supplierId).toBeNull();
    expect(entries[1].offer.sourceType).toBe("external_provider");
    expect(text()).toContain("2 offers published");
    expect(
      document.body.querySelector('[aria-label="Import batch summary"]')
    ).toBeNull();
    await click("Done");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(node('[aria-label="Saved offer catalogue"]')).toBeTruthy();
    expect(remote.import).toHaveBeenCalledTimes(1);
  });

  it("keeps uncertain match filters optional and preserves selection and edits across filtering", async () => {
    const source = preparation(12);
    source.rows.forEach((row, index) => {
      if (index % 2 === 0)
        row.offer = {
          ...row.offer,
          sourceType: "supplier",
          supplierId: 723,
          supplierName: "Synthetic active supplier",
        };
    });
    remote.prepare.mockResolvedValueOnce(source);
    await openAndLoad();
    await click("Edit row 2");
    await fill(form("title"), "Retained optional edit");
    await click("Next import rows");
    expect(text()).toContain("Page 2 of 2");
    await fill("#agent-rates-filter", "uncertain");
    expect(text()).toContain("Page 1 of 1");
    expect(
      document.body.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(6);
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Retained optional edit"
    );
    expect(button("Save 12 as drafts").disabled).toBe(false);
    expect(button("Publish 12 offers").disabled).toBe(false);
    await fill("#agent-rates-filter", "all");
    expect(
      document.body.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    expect(
      node<HTMLInputElement>('input[aria-label^="Select row 2:"]').checked
    ).toBe(true);
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Retained optional edit"
    );
    noWrites();
  });

  it("identifies and opens the first incomplete entry on deliberate publication without requiring all rows to be opened", async () => {
    const source = preparation(12);
    source.rows[9].offer.eligibility = "";
    remote.prepare.mockResolvedValueOnce(source);
    await openAndLoad();
    const entries = disclosure("View / edit entries (12)");
    expect(entries.open).toBe(false);
    await click("Publish 12 offers");
    expect(entries.open).toBe(true);
    expect(node('[role="alert"]').textContent).toContain(
      "Row 11: Synthetic provider 10 — check eligibility."
    );
    expect(text()).toContain("Page 2 of 2");
    expect(node<HTMLInputElement>(form("eligibility")).value).toBe("");
    expect(window.confirm).not.toHaveBeenCalled();
    noWrites();
    await fill(form("eligibility"), "Confirm provider eligibility");
    await click("Publish 12 offers");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.import.mock.calls[0][0].entries[9].offer.eligibility).toBe(
      "Confirm provider eligibility"
    );
  });

  it("freezes inclusion, matching and entry edits after an uncertain save until explicit reconciliation", async () => {
    remote.import.mockRejectedValueOnce(new Error(PRIVATE_ERROR));
    await openAndLoad();
    await click("Edit row 2");
    await fill(form("title"), "Owned uncertain entry");
    const matches = disclosure("Optional supplier suggestions (2)");
    await act(async () => matches.querySelector("summary")!.click());
    await click("Save 2 as drafts");
    expect(text()).toContain("outcome is unconfirmed");
    expect(
      node<HTMLInputElement>('input[aria-label^="Select row 2:"]').disabled
    ).toBe(true);
    expect(node<HTMLSelectElement>("#agent-rates-match").disabled).toBe(true);
    expect(
      node<HTMLFieldSetElement>(
        '[aria-label="Edit selected import row"] fieldset'
      ).disabled
    ).toBe(true);
    expect(button("Change spreadsheet").disabled).toBe(true);
    // Even synthetic events that bypass native disabled controls cannot change proposals.
    await fill(form("title"), "Blocked uncertain edit");
    await fill("#agent-rates-match", "723");
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Owned uncertain entry"
    );
    expect(node<HTMLSelectElement>("#agent-rates-match").value).toBe(
      "external"
    );
    expect(remote.import).toHaveBeenCalledTimes(1);
    await click("Refresh saved results (keep edits)");
    expect(
      node<HTMLInputElement>('input[aria-label^="Select row 2:"]').disabled
    ).toBe(false);
    expect(button("Change spreadsheet").disabled).toBe(false);
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Owned uncertain entry"
    );
    await fill(form("title"), "Explicit edit after reconciliation");
    expect(node<HTMLInputElement>(form("title")).value).toBe(
      "Explicit edit after reconciliation"
    );
    expect(remote.import).toHaveBeenCalledTimes(1);
  });
});

describe("mounted external incentive editing policy", () => {
  it("preserves incentive on source changes, enables external incentives, rejects customer promotions, and retains legacy hotel rate-only policy", async () => {
    await render();
    await click("Create offer");
    await fill("#admin-offer-title", "Manual reward programme");
    await fill("#admin-offer-source", "external_provider");
    expect(node<HTMLSelectElement>("#admin-offer-type").value).toBe(
      "incentive"
    );
    expect(
      node<HTMLOptionElement>('#admin-offer-type option[value="incentive"]')
        .disabled
    ).toBe(false);
    expect(
      node<HTMLOptionElement>(
        '#admin-offer-type option[value="customer_promotion"]'
      ).disabled
    ).toBe(true);
    await fill("#admin-offer-group-name", "Manual external provider");
    const valid = {
      ...emptyOffer(),
      title: "Manual reward programme",
      sourceType: "external_provider" as const,
      supplierName: "Manual external provider",
    };
    expect(supplierIncentiveInputSchema.safeParse(valid).success).toBe(true);
    expect(
      supplierIncentiveInputSchema.safeParse({
        ...valid,
        offerType: "customer_promotion",
      }).success
    ).toBe(false);
    // Also exercise the actual workspace's local validation, not just a helper.
    await fill("#admin-offer-type", "customer_promotion");
    await click("Save draft");
    expect(node('[role="alert"]').textContent).toContain(
      "customer promotions require an existing supplier"
    );
    noWrites();
    await fill("#admin-offer-type", "incentive");
    await fill("#admin-offer-source", "supplier");
    expect(node<HTMLSelectElement>("#admin-offer-type").value).toBe(
      "incentive"
    );
    await fill("#admin-offer-source", "external_provider");
    expect(node<HTMLSelectElement>("#admin-offer-type").value).toBe(
      "incentive"
    );
    await fill("#admin-offer-source", "hotel_group");
    expect(node<HTMLSelectElement>("#admin-offer-type").value).toBe(
      "agent_rate"
    );
    expect(
      node<HTMLOptionElement>('#admin-offer-type option[value="incentive"]')
        .disabled
    ).toBe(true);
    await fill("#admin-offer-group-name", "Legacy hotel group");
    await fill("#admin-offer-type", "incentive");
    await click("Save draft");
    expect(node('[role="alert"]').textContent).toContain(
      "Standalone hotel/group offers are agent rates"
    );
    noWrites();
    await fill("#admin-offer-type", "agent_rate");
    await fill("#admin-offer-source", "external_provider");
    await fill("#admin-offer-type", "incentive");
    await fill("#admin-offer-group-name", "Manual external provider");
    await click("Save draft");
    expect(remote.save).toHaveBeenCalledTimes(1);
    expect(remote.save.mock.calls[0][0].offer).toMatchObject({
      sourceType: "external_provider",
      offerType: "incentive",
      supplierId: null,
    });
  });

  it("converts an existing supplier customer promotion to a valid agent rate rather than retaining an unsupported external type", async () => {
    await render();
    await click("Create offer");
    await fill("#admin-offer-type", "customer_promotion");
    await fill("#admin-offer-source", "external_provider");
    expect(node<HTMLSelectElement>("#admin-offer-type").value).toBe(
      "agent_rate"
    );
    expect(
      node<HTMLOptionElement>('#admin-offer-type option[value="incentive"]')
        .disabled
    ).toBe(false);
    noWrites();
  });
});
