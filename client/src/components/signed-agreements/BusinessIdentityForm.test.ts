// @vitest-environment happy-dom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BusinessIdentityForm,
  emptyBusinessIdentity,
  readBusinessIdentity,
  type BusinessIdentityDraft,
} from "./BusinessIdentityForm";

const valid = (): BusinessIdentityDraft => ({
  businessType: "sole_trader",
  legalName: "  Synthetic Legal Party  ",
  tradingName: "  Synthetic Brand  ",
  businessAddress: "  123 Synthetic Street, Test Town  ",
  companyNumber: "",
  signerRole: "  Owner  ",
  authorityConfirmed: true,
});
let root: Root;
let container: HTMLDivElement;
let latest: BusinessIdentityDraft;
const render = (node: React.ReactNode) => act(async () => root.render(node));
function Controlled({
  initial = emptyBusinessIdentity(),
  disabled = false,
  idPrefix,
  testOnly = false,
}: {
  initial?: BusinessIdentityDraft;
  disabled?: boolean;
  idPrefix?: string;
  testOnly?: boolean;
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return React.createElement(BusinessIdentityForm, {
    value,
    onChange: setValue,
    disabled,
    idPrefix,
    testOnly,
  });
}
async function input(
  field: string,
  value: string,
  prefix = "business-identity"
) {
  const node = container.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(`#${prefix}-${field}`)!;
  expect(node).not.toBeNull();
  await act(async () => {
    const prototype =
      node.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : node.tagName === "SELECT"
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const confirm = () =>
  act(async () => {
    container
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!
      .click();
  });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in synthetic identity tests");
    })
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("BusinessIdentityForm (actual mounted controlled form)", () => {
  it("starts blank without inferred legal party or authority, with native labelled controls", async () => {
    await render(React.createElement(Controlled));
    expect(latest).toEqual(emptyBusinessIdentity());
    expect(latest.legalName).toBe("");
    expect(latest.authorityConfirmed).toBe(false);
    expect(readBusinessIdentity(latest)).toBeNull();
    const select = container.querySelector<HTMLSelectElement>("select")!;
    expect(select.id).toBe("business-identity-business-type");
    expect(select.value).toBe("sole_trader");
    expect(
      Array.from(select.options).map(option => [option.value, option.text])
    ).toEqual([
      ["sole_trader", "Sole trader"],
      ["company", "Company"],
      ["other", "Other"],
    ]);
    for (const control of Array.from(
      container.querySelectorAll("input, select, textarea")
    )) {
      expect(
        container.querySelector(`label[for="${control.id}"]`)
      ).not.toBeNull();
    }
    expect(container.textContent).toContain("full personal legal name");
    expect(container.textContent).toContain(
      "frozen with your signed agreement"
    );
    expect(container.textContent).toContain(
      "separate from your editable profile"
    );
    expect(
      container.querySelector("#business-identity-company-number")
    ).toBeNull();
  });
  it("becomes valid only after actual legal details and explicit authority, returning normalized data", async () => {
    await render(React.createElement(Controlled));
    await input("legal-name", valid().legalName);
    await input("trading-name", valid().tradingName);
    await input("business-address", valid().businessAddress);
    await input("signer-role", valid().signerRole);
    expect(readBusinessIdentity(latest)).toBeNull();
    await confirm();
    expect(readBusinessIdentity(latest)).toEqual({
      businessType: "sole_trader",
      legalName: "Synthetic Legal Party",
      tradingName: "Synthetic Brand",
      businessAddress: "123 Synthetic Street, Test Town",
      signerRole: "Owner",
      authorityConfirmed: true,
    });
  });
  it.each([
    ["legal-name", "Changed Legal Party"],
    ["trading-name", "Changed Brand"],
    ["business-address", "456 Changed Street"],
    ["signer-role", "Partner"],
    ["business-type", "other"],
  ])(
    "revokes authority on any %s edit without changing other details",
    async (field, value) => {
      await render(React.createElement(Controlled, { initial: valid() }));
      expect(readBusinessIdentity(latest)).not.toBeNull();
      await input(field, value);
      expect(latest.authorityConfirmed).toBe(false);
      expect(
        container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
          .checked
      ).toBe(false);
      expect(readBusinessIdentity(latest)).toBeNull();
      await confirm();
      expect(readBusinessIdentity(latest)).not.toBeNull();
    }
  );
  it("requires exact company name and company number, clearing number and authority when switching away", async () => {
    await render(React.createElement(Controlled, { initial: valid() }));
    await input("business-type", "company");
    expect(container.textContent).toContain("Exact registered company name");
    expect(
      container.querySelector<HTMLInputElement>(
        "#business-identity-company-number"
      )!.required
    ).toBe(true);
    await confirm();
    expect(readBusinessIdentity(latest)).toBeNull();
    await input("company-number", "  01234567  ");
    expect(latest.authorityConfirmed).toBe(false);
    await confirm();
    expect(readBusinessIdentity(latest)?.companyNumber).toBe("01234567");
    await input("business-type", "other");
    expect(latest.companyNumber).toBe("");
    expect(latest.authorityConfirmed).toBe(false);
    expect(
      container.querySelector("#business-identity-company-number")
    ).toBeNull();
    await confirm();
    expect(readBusinessIdentity(latest)?.companyNumber).toBeUndefined();
    await input("business-type", "company");
    expect(latest.companyNumber).toBe("");
    expect(readBusinessIdentity(latest)).toBeNull();
  });
  it("uses custom IDs and test-specific authority without implying real terms acceptance", async () => {
    await render(
      React.createElement(Controlled, {
        idPrefix: "private-test",
        testOnly: true,
      })
    );
    expect(container.querySelector("#private-test-legal-name")).not.toBeNull();
    expect(container.querySelector("#business-identity-legal-name")).toBeNull();
    expect(container.textContent).toContain("For this TEST only");
    expect(container.textContent).toContain(
      "This is not real terms acceptance"
    );
    expect(container.textContent).not.toContain(
      "frozen with your signed agreement"
    );
  });
  it("disables every native control and prevents actual authority click when denied or pending", async () => {
    await render(
      React.createElement(Controlled, { initial: valid(), disabled: true })
    );
    for (const node of Array.from(
      container.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >("input, textarea, select")
    )) {
      expect(node.disabled).toBe(true);
    }
    await confirm();
    expect(latest.authorityConfirmed).toBe(true);
  });
});

describe("readBusinessIdentity (shared schema, no authority coercion)", () => {
  it("omits empty optional fields without modifying its string-valued draft", () => {
    const draft = { ...valid(), tradingName: "  " };
    const normalized = readBusinessIdentity(draft)!;
    expect(normalized.tradingName).toBeUndefined();
    expect(normalized.companyNumber).toBeUndefined();
    expect(draft.tradingName).toBe("  ");
    expect(draft.companyNumber).toBe("");
  });
  it.each([
    ["legalName", " "],
    ["legalName", "a"],
    ["legalName", "x".repeat(201)],
    ["tradingName", "x".repeat(201)],
    ["businessAddress", "abcd"],
    ["businessAddress", "x".repeat(1001)],
    ["signerRole", "a"],
    ["signerRole", "x".repeat(101)],
    ["authorityConfirmed", false],
    ["companyNumber", "12345678"],
  ] as const)(
    "rejects invalid %s rather than forcing authority or hiding stale company data",
    (field, value) => {
      expect(readBusinessIdentity({ ...valid(), [field]: value })).toBeNull();
    }
  );
  it("checks company-only number length and trimmed required value", () => {
    const draft = { ...valid(), businessType: "company" as const };
    for (const companyNumber of ["", "  ", "x".repeat(51)]) {
      expect(readBusinessIdentity({ ...draft, companyNumber })).toBeNull();
    }
    expect(
      readBusinessIdentity({ ...draft, companyNumber: "0" })
    ).not.toBeNull();
  });
  it("accepts the shared contract's inclusive trimmed limits", () => {
    expect(
      readBusinessIdentity({
        ...valid(),
        legalName: " ab ",
        businessAddress: " abcde ",
        signerRole: " ab ",
      })
    ).not.toBeNull();
    expect(
      readBusinessIdentity({
        ...valid(),
        businessType: "company",
        legalName: "x".repeat(200),
        tradingName: "x".repeat(200),
        businessAddress: "x".repeat(1000),
        signerRole: "x".repeat(100),
        companyNumber: "x".repeat(50),
      })
    ).not.toBeNull();
  });
});
