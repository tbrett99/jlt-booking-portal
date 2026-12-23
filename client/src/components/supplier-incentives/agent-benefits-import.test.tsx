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

const BENEFITS = "Load benefits directory (63 entries)";
const SUPPLIED = "Load supplied list (58 entries)";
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
        { id: 723, name: "Synthetic active supplier", reason: "exact_name" },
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
const text = () => host.textContent ?? "";
function node<T extends Element = HTMLInputElement>(selector: string): T {
  const value = host.querySelector<T>(selector);
  expect(value, selector).toBeTruthy();
  return value!;
}
function button(label: string) {
  const value = Array.from(host.querySelectorAll("button")).find(
    item => item.textContent?.trim() === label
  );
  expect(value, label).toBeTruthy();
  return value!;
}
async function click(label: string) {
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
  await click("Import agent rates");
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
async function chooseRow(number = 2) {
  await act(async () =>
    node<HTMLInputElement>(`input[aria-label^="Select row ${number}:"]`).click()
  );
}
async function reviewRow() {
  await act(async () =>
    node<HTMLInputElement>(
      '[aria-label="Review selected import row"] input[type="checkbox"]'
    ).click()
  );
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
  it("keeps the original panel and 58-entry action, and prepares 63 entries only on the distinct explicit action", async () => {
    remote.prepare.mockResolvedValueOnce(preparation(63));
    await render();
    expect(node('[aria-label="Import agent rates"]')).toBeTruthy();
    expect(remote.prepare).not.toHaveBeenCalled();
    await click("Import agent rates");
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
    expect(text()).toContain("63 proposals");
    expect(
      host.querySelectorAll('[aria-label="Agent rate proposals"] li')
    ).toHaveLength(8);
    expect(
      host.querySelector('[aria-label="Review selected import row"]')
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
    await click("Import agent rates");
    const normalized = text().replace(/\s+/g, " ");
    expect(normalized).toContain(
      "Hotel Group / Company | Website | Action | Agent Rates"
    );
    expect(normalized).toContain(HEADERS.join(" | "));
    expect(normalized).toContain("CSV only");
    const file = await selectFile();
    expect(remote.prepare).not.toHaveBeenCalled();
    await click("Prepare spreadsheet proposals");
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
      await click("Create offer");
      await fill("#admin-offer-title", "Separate unsaved editor draft");
      await click("Review row 2");
      await fill(form("title"), "Retained import edit");
      await chooseRow();
      await reviewRow();
      const file = await selectFile();
      remote.prepare.mockRejectedValueOnce({
        data: { code },
        message: PRIVATE_ERROR,
      });
      await click(BENEFITS);
      const alert = node('[role="alert"]').textContent ?? "";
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
        node<HTMLInputElement>(
          '[aria-label="Review selected import row"] input[type="checkbox"]'
        ).checked
      ).toBe(true);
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
      await click("Import agent rates");
      await click(BENEFITS);
      expect(node('[role="alert"]').textContent).toBe(FALLBACK);
      expect(text()).not.toContain(PRIVATE_ERROR);
      expect(remote.prepare).toHaveBeenCalledTimes(1);
      noWrites();
    }
  );

  it("preserves a selected CSV and import edits after a real file-read/upload preparation rejection", async () => {
    await openAndLoad();
    await click("Review row 2");
    await fill(form("title"), "Retain on upload rejection");
    const file = await selectFile();
    remote.prepare.mockRejectedValueOnce({
      data: { code: "BAD_REQUEST" },
      message: PRIVATE_ERROR,
    });
    await click("Prepare spreadsheet proposals");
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
    await click("Review row 2");
    await fill(form("title"), "Do not replace");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click(SUPPLIED);
    expect(remote.prepare).toHaveBeenCalledTimes(1);
    expect(node<HTMLInputElement>(form("title")).value).toBe("Do not replace");
    noWrites();
  });

  it("preserves incentive type and protected content through explicit matching, unmatching and draft save", async () => {
    await openAndLoad();
    await click("Review row 2");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    await reviewRow();
    await fill("#agent-rates-match", "723");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    expect(node<HTMLSelectElement>(form("source")).value).toBe("supplier");
    expect(
      node<HTMLInputElement>(
        '[aria-label="Review selected import row"] input[type="checkbox"]'
      ).checked
    ).toBe(false);
    await fill("#agent-rates-match", "external");
    expect(node<HTMLSelectElement>(form("type")).value).toBe("incentive");
    expect(node<HTMLInputElement>(form("group-name")).value).toBe(
      "Synthetic provider 1"
    );
    expect(node<HTMLInputElement>(form("code")).value).toBe(
      "SYNTHETIC-PROTECTED-CODE"
    );
    expect(node<HTMLInputElement>(form("website")).value).toBe("");
    await chooseRow();
    noWrites();
    await click("Save selected as drafts (1)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.import).toHaveBeenCalledWith({
      expectedRevision: 7,
      entries: [
        {
          sourceKey: preparation().rows[0].sourceKey,
          reviewed: false,
          offer: { ...preparation().rows[0].offer, status: "draft" },
        },
      ],
    });
    expect(remote.save).not.toHaveBeenCalled();
    expect(text()).toContain("1 offer saved as private drafts");
  });

  it("requires every selected incentive/rate row to be individually reviewed and a separate publication confirmation", async () => {
    await openAndLoad();
    await chooseRow();
    await chooseRow(3);
    expect(button("Publish selected reviewed rows (2)").disabled).toBe(true);
    await click("Review row 2");
    await reviewRow();
    await fill(form("details"), "Reviewed reward terms");
    expect(
      node<HTMLInputElement>(
        '[aria-label="Review selected import row"] input[type="checkbox"]'
      ).checked
    ).toBe(false);
    await reviewRow();
    expect(button("Publish selected reviewed rows (2)").disabled).toBe(true);
    await click("Review row 3");
    await reviewRow();
    noWrites();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await click("Publish selected reviewed rows (2)");
    noWrites();
    await click("Publish selected reviewed rows (2)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(
      remote.import.mock.calls[0][0].entries.map((entry: any) => [
        entry.offer.offerType,
        entry.offer.status,
        entry.reviewed,
      ])
    ).toEqual([
      ["incentive", "published", true],
      ["agent_rate", "published", true],
    ]);
    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining("2 individually reviewed offers")
    );
  });

  it("rechecks fresh administrator authority before preparing the new source", async () => {
    await render();
    await click("Import agent rates");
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
    await click("Review row 2");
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
    await chooseRow();
    await click("Save selected as drafts (1)");
    expect(text()).toContain("outcome is unconfirmed");
    expect(button(BENEFITS).closest("fieldset")!.disabled).toBe(true);
    expect(button("Save selected as drafts (1)").disabled).toBe(true);
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(remote.overview).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain(PRIVATE_ERROR);
    await click("Reconcile saved imports (keep edits)");
    expect(remote.import).toHaveBeenCalledTimes(1);
    expect(button("Save selected as drafts (1)").disabled).toBe(false);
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
