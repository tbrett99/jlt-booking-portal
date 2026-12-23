// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCurrentAgreementFeeSchedule,
  CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
} from "@shared/agreement-fee-schedule";

const mock = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  authError: null as Error | null,
  status: vi.fn(),
  testSigning: vi.fn(),
  sign: vi.fn(),
  pending: false,
  reset: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.authError,
    refresh: mock.refresh,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: mock.success, error: mock.error },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: { terms: { getStatus: { query: mock.status } } },
    }),
    termsFees: {
      getFeeSchedule: { useQuery: () => ({ data: getCurrentAgreementFeeSchedule(), error: null, isFetching: false }) },
    },
    terms: {
      testSigning: {
        useMutation: () => ({
          mutateAsync: mock.testSigning,
          reset: mock.reset,
        }),
      },
      sign: {
        useMutation: () => ({
          mutateAsync: mock.sign,
          isPending: mock.pending,
        }),
      },
    },
  },
}));
// Only the external canvas package is doubled: real form, dialogs, actor guards,
// DrawnSignature, FileReader, URL ownership and signing controllers are mounted.
vi.mock("react-signature-canvas", async () => {
  const R = await import("react");
  return {
    default: R.forwardRef(({ onEnd, canvasProps }: any, ref: any) => {
      const drawn = R.useRef(false);
      R.useImperativeHandle(ref, () => ({
        clear: () => {
          drawn.current = false;
        },
        isEmpty: () => !drawn.current,
        toDataURL: () => "data:image/png;base64,c2lnbmF0dXJl",
      }));
      return R.createElement("canvas", {
        ...canvasProps,
        onPointerUp: () => {
          drawn.current = true;
          onEnd?.();
        },
      });
    }),
  };
});

import { TestSigningDialog } from "./TestSigningDialog";
import { TermsSigningBanner } from "../TermsSigningBanner";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

const human = (role = "admin", id = 7) => ({
  id,
  role,
  name: "Synthetic Signer",
  isActive: true,
  readOnly: false,
});
const hash = "a".repeat(64);
const original = "%PDF-1.7\nsynthetic original bytes";
const result = () => ({
  testOnly: true,
  signedPdfBase64: btoa("%PDF-1.7\nTEST signed bytes"),
  certificatePdfBase64: btoa("%PDF-1.7\nTEST certificate bytes"),
  originalSha256: hash,
  signedSha256: "b".repeat(64),
  certificateSha256: "c".repeat(64),
  originalPageCount: 2,
});
const company = {
  businessType: "company",
  legalName: "Synthetic Registered Company Ltd",
  tradingName: "Synthetic Brand",
  businessAddress: "123 Synthetic Registered Street",
  companyNumber: "01234567",
  signerRole: "Director",
  authorityConfirmed: true,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
let root: Root;
let container: HTMLDivElement;
let close: ReturnType<typeof vi.fn>;
let created: ReturnType<typeof vi.spyOn<typeof URL, "createObjectURL">>;
let revoked: ReturnType<typeof vi.spyOn<typeof URL, "revokeObjectURL">>;
const render = (node: React.ReactNode) => act(async () => root.render(node));
const showTest = (locked = false) =>
  render(
    React.createElement(
      PortalSessionContext.Provider,
      { value: { locked, retainedUser: mock.user } },
      React.createElement(TestSigningDialog, { onClose: close })
    )
  );
const showTerms = (locked = false) =>
  render(
    React.createElement(
      PortalSessionContext.Provider,
      { value: { locked, retainedUser: mock.user } },
      React.createElement(TermsSigningBanner)
    )
  );
const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    node => node.textContent?.trim() === label
  )!;
const click = (label: string) => act(async () => button(label).click());
const check = (selector: string) =>
  act(async () => {
    document
      .querySelector<HTMLInputElement | HTMLButtonElement>(selector)!
      .click();
  });
const downloads = () =>
  Array.from(document.querySelectorAll<HTMLAnchorElement>("a[download]"));
const generateLabel = "Generate TEST signed copy & certificate";
async function input(selector: string, value: string) {
  const node = document.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(selector)!;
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
async function identity(
  prefix: string,
  businessType = "company",
  confirm = true
) {
  await input(`#${prefix}-business-type`, businessType);
  await input(`#${prefix}-legal-name`, `  ${company.legalName}  `);
  await input(`#${prefix}-trading-name`, `  ${company.tradingName}  `);
  await input(`#${prefix}-business-address`, `  ${company.businessAddress}  `);
  if (businessType === "company")
    await input(`#${prefix}-company-number`, `  ${company.companyNumber}  `);
  await input(`#${prefix}-signer-role`, `  ${company.signerRole}  `);
  if (confirm) await check(`#${prefix}-authority-confirmed`);
}
async function choose() {
  const node = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(node, "files", {
      configurable: true,
      value: [new File([original], "terms.pdf", { type: "application/pdf" })],
    });
    node.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
const draw = () =>
  act(async () => {
    document
      .querySelector("canvas")!
      .dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
async function testReady(withIdentity = true) {
  await showTest();
  await choose();
  await input("#test-signing-version", "Private December");
  await draw();
  await check("#test-signing-consent");
  if (withIdentity) await identity("test-business-identity");
}
async function termsReady(withIdentity = true) {
  mock.user = human("agent");
  await showTerms();
  await click("Review & Sign");
  await input("#signedName", "Synthetic Signer");
  await draw();
  await check("#agree-terms");
  if (withIdentity) await identity("terms-business-identity");
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.user = human();
  mock.loading = false;
  mock.authError = null;
  mock.pending = false;
  mock.testSigning.mockResolvedValue(result());
  mock.sign.mockResolvedValue({ success: true });
  mock.status.mockResolvedValue({
    hasActiveTerm: true,
    hasSigned: false,
    activeVersion: {
      id: 18,
      versionLabel: "December terms",
      documentSha256: hash,
      documentUrl: "/api/agreement-versions/terms/18/original",
      feeSchedule: getCurrentAgreementFeeSchedule(),
    },
  });
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (
      args[0] instanceof Error &&
      args[0].message.includes("Iframe page loading is disabled")
    )
      return;
    log(...args);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in synthetic identity tests");
    })
  );
  created = vi.spyOn(URL, "createObjectURL");
  revoked = vi.spyOn(URL, "revokeObjectURL");
  vi.spyOn(window.localStorage, "setItem");
  vi.spyOn(window.sessionStorage, "setItem");
  close = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(window.localStorage.setItem).not.toHaveBeenCalled();
  expect(window.sessionStorage.setItem).not.toHaveBeenCalled();
  for (const item of created.mock.results)
    if (item.type === "return")
      expect(revoked).toHaveBeenCalledWith(item.value);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Private TEST business identity (actual mounted controller)", () => {
  it("does not infer a legal party from default signer name, and requires identity plus separate TEST acknowledgment", async () => {
    await testReady(false);
    expect(
      document.querySelector<HTMLInputElement>("#test-signing-name")!.value
    ).toBe("Synthetic Signer");
    expect(
      document.querySelector<HTMLInputElement>(
        "#test-business-identity-legal-name"
      )!.value
    ).toBe("");
    expect(button(generateLabel).disabled).toBe(true);
    await click(generateLabel);
    expect(mock.testSigning).not.toHaveBeenCalled();
    await identity("test-business-identity", "company", false);
    expect(button(generateLabel).disabled).toBe(true);
    await check("#test-business-identity-authority-confirmed");
    expect(button(generateLabel).disabled).toBe(false);
    await check("#test-signing-consent");
    expect(button(generateLabel).disabled).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        "#test-business-identity-authority-confirmed"
      )!.checked
    ).toBe(true);
    expect(document.body.textContent).toContain("For this TEST only");
    expect(document.body.textContent).toContain(
      "no terms acceptance will be recorded"
    );
  });
  it("sends only normalized supplied identity with the approved TEST payload, keeping output in private blobs", async () => {
    await testReady();
    await click(generateLabel);
    expect(mock.testSigning).toHaveBeenCalledWith({
      pdfBase64: btoa(original),
      fileName: "terms.pdf",
      versionLabel: "Private December",
      signedName: "Synthetic Signer",
      signatureImage: "data:image/png;base64,c2lnbmF0dXJl",
      testConsent: true,
      businessIdentity: company,
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    expect(downloads()).toHaveLength(2);
    for (const link of downloads()) expect(link.href).toMatch(/^blob:/);
    expect(mock.sign).not.toHaveBeenCalled();
  });
  it.each([
    ["legal-name", "x"],
    ["legal-name", "x".repeat(201)],
    ["trading-name", "x".repeat(201)],
    ["business-address", "abcd"],
    ["business-address", "x".repeat(1001)],
    ["company-number", "  "],
    ["company-number", "x".repeat(51)],
    ["signer-role", "x"],
    ["signer-role", "x".repeat(101)],
  ])(
    "fails closed for invalid %s even with authority and TEST acknowledgment",
    async (field, value) => {
      await testReady();
      await input(`#test-business-identity-${field}`, value);
      await check("#test-business-identity-authority-confirmed");
      expect(button(generateLabel).disabled).toBe(true);
      await click(generateLabel);
      expect(mock.testSigning).not.toHaveBeenCalled();
    }
  );
  it.each([
    ["legal-name", "Changed Legal Party Ltd"],
    ["trading-name", "Changed Brand"],
    ["business-address", "456 Changed Street"],
    ["company-number", "87654321"],
    ["signer-role", "Owner"],
    ["business-type", "other"],
    ["authority-confirmed", ""],
  ])(
    "revokes private generated results on every %s edit",
    async (field, value) => {
      await testReady();
      await click(generateLabel);
      const previous = downloads().map(link => link.href);
      expect(previous).toHaveLength(2);
      if (field === "authority-confirmed")
        await check("#test-business-identity-authority-confirmed");
      else await input(`#test-business-identity-${field}`, value);
      expect(downloads()).toHaveLength(0);
      expect(
        document.querySelector('iframe[title="TEST signed PDF preview"]')
      ).toBeNull();
      for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
      expect(button(generateLabel).disabled).toBe(true);
      expect(
        document
          .querySelector<HTMLButtonElement>("#test-signing-consent")!
          .getAttribute("data-state")
      ).toBe("checked");
      if (field === "business-type") {
        expect(
          document.querySelector("#test-business-identity-company-number")
        ).toBeNull();
        await check("#test-business-identity-authority-confirmed");
        await click(generateLabel);
        expect(
          mock.testSigning.mock.calls.at(-1)![0].businessIdentity
        ).not.toHaveProperty("companyNumber");
      }
    }
  );
  it("disables identity controls while pending and ignores a synthetic identity edit's late result", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await testReady();
    await act(async () => {
      button(generateLabel).click();
      button(generateLabel).click();
    });
    expect(mock.testSigning).toHaveBeenCalledTimes(1);
    for (const node of Array.from(
      document.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >("fieldset input, fieldset select, fieldset textarea")
    )) {
      expect(node.disabled).toBe(true);
    }
    await input("#test-business-identity-legal-name", "Changed while pending");
    const before = created.mock.calls.length;
    await act(async () => pending.resolve(result()));
    expect(downloads()).toHaveLength(0);
    expect(created.mock.calls.length).toBe(before);
    expect(document.body.textContent).not.toContain("TEST generated");
  });
  it.each(["actor", "lock", "close"])(
    "clears identity and rejects private late results after %s",
    async change => {
      const pending = deferred<ReturnType<typeof result>>();
      mock.testSigning.mockReturnValue(pending.promise);
      await testReady();
      await click(generateLabel);
      if (change === "actor") {
        mock.user = human("admin", 8);
        await showTest();
      }
      if (change === "lock") await showTest(true);
      if (change === "close") await click("Close test");
      const before = created.mock.calls.length;
      await act(async () => pending.resolve(result()));
      expect(downloads()).toHaveLength(0);
      expect(created.mock.calls.length).toBe(before);
      if (change === "actor") {
        expect(
          document.querySelector<HTMLInputElement>(
            "#test-business-identity-legal-name"
          )!.value
        ).toBe("");
        expect(
          document.querySelector<HTMLInputElement>(
            "#test-business-identity-authority-confirmed"
          )!.checked
        ).toBe(false);
      } else
        expect(
          document.querySelector("#test-business-identity-legal-name")
        ).toBeNull();
    }
  );
  it("reset removes identity, authority, company number and generated outputs, not just the test acknowledgment", async () => {
    await testReady();
    await click(generateLabel);
    await click("Reset test");
    expect(downloads()).toHaveLength(0);
    expect(
      document.querySelector<HTMLSelectElement>(
        "#test-business-identity-business-type"
      )!.value
    ).toBe("sole_trader");
    expect(
      document.querySelector<HTMLInputElement>(
        "#test-business-identity-legal-name"
      )!.value
    ).toBe("");
    expect(
      document.querySelector<HTMLInputElement>(
        "#test-business-identity-authority-confirmed"
      )!.checked
    ).toBe(false);
    expect(
      document.querySelector("#test-business-identity-company-number")
    ).toBeNull();
    expect(button(generateLabel).disabled).toBe(true);
  });
});

describe("Frozen terms business identity (actual mounted controller)", () => {
  it("requires actual identity and separate authority despite signed name, genuine drawn signature and terms consent", async () => {
    await termsReady(false);
    expect(
      document.querySelector<HTMLInputElement>(
        "#terms-business-identity-legal-name"
      )!.value
    ).toBe("");
    expect(button("Confirm & Sign").disabled).toBe(true);
    await identity("terms-business-identity", "company", false);
    expect(button("Confirm & Sign").disabled).toBe(true);
    await check("#terms-business-identity-authority-confirmed");
    expect(button("Confirm & Sign").disabled).toBe(false);
    await check("#agree-terms");
    expect(button("Confirm & Sign").disabled).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>(
        "#terms-business-identity-authority-confirmed"
      )!.checked
    ).toBe(true);
    await check("#agree-terms");
    await input(
      "#terms-business-identity-legal-name",
      "Actual Changed Party Ltd"
    );
    expect(button("Confirm & Sign").disabled).toBe(true);
    expect(
      document
        .querySelector<HTMLButtonElement>("#agree-terms")!
        .getAttribute("data-state")
    ).toBe("checked");
    await click("Confirm & Sign");
    expect(mock.sign).not.toHaveBeenCalled();
  });
  it("submits normalized company details bound to exact frozen terms and unchanged signature", async () => {
    await termsReady();
    await click("Confirm & Sign");
    expect(mock.sign).toHaveBeenCalledWith({
      signedName: "Synthetic Signer",
      signatureImage: "data:image/png;base64,c2lnbmF0dXJl",
      signingUserAgent: navigator.userAgent,
      termsVersionId: 18,
      documentSha256: hash,
      consentConfirmed: true,
      businessIdentity: company,
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    expect(mock.success).toHaveBeenCalledTimes(1);
    expect(mock.testSigning).not.toHaveBeenCalled();
  });
  it("blocks schema-invalid identity even after explicit authority, then allows corrected identity", async () => {
    await termsReady();
    await input("#terms-business-identity-company-number", "  ");
    await check("#terms-business-identity-authority-confirmed");
    expect(button("Confirm & Sign").disabled).toBe(true);
    await click("Confirm & Sign");
    expect(mock.sign).not.toHaveBeenCalled();
    await input("#terms-business-identity-company-number", "01234567");
    expect(button("Confirm & Sign").disabled).toBe(true);
    await check("#terms-business-identity-authority-confirmed");
    expect(button("Confirm & Sign").disabled).toBe(false);
  });
  it.each(["actor", "lock"])(
    "resets identity and ignores an in-flight signing result after %s change",
    async change => {
      const pending = deferred<{ success: boolean }>();
      mock.sign.mockReturnValue(pending.promise);
      await termsReady();
      await click("Confirm & Sign");
      if (change === "actor") mock.user = human("agent", 8);
      await showTerms(change === "lock");
      await act(async () => pending.resolve({ success: true }));
      expect(mock.success).not.toHaveBeenCalled();
      expect(
        document.querySelector("#terms-business-identity-legal-name")
      ).toBeNull();
      if (change === "actor") {
        await click("Review & Sign");
        expect(
          document.querySelector<HTMLInputElement>(
            "#terms-business-identity-legal-name"
          )!.value
        ).toBe("");
        expect(
          document.querySelector<HTMLInputElement>(
            "#terms-business-identity-authority-confirmed"
          )!.checked
        ).toBe(false);
        expect(button("Confirm & Sign").disabled).toBe(true);
      }
    }
  );
  it("disables every identity control and sign action during pending terms mutation", async () => {
    const pending = deferred<{ success: boolean }>();
    mock.sign.mockReturnValue(pending.promise);
    await termsReady();
    await click("Confirm & Sign");
    mock.pending = true;
    await showTerms();
    for (const node of Array.from(
      document.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >("fieldset input, fieldset select, fieldset textarea")
    ))
      expect(node.disabled).toBe(true);
    expect(button("Signing…").disabled).toBe(true);
    await act(async () => pending.resolve({ success: true }));
  });
  it("keeps legacy typed acceptance exactly unchanged: no business form, authority, drawn signature or invented PDF binding", async () => {
    mock.user = human("agent");
    mock.status.mockResolvedValue({
      hasActiveTerm: true,
      hasSigned: false,
      activeVersion: { id: 3, versionLabel: "Legacy May agreement" },
    });
    await showTerms();
    await click("Review & Sign");
    expect(document.querySelector("fieldset, canvas")).toBeNull();
    expect(document.querySelector('a[href*="2026-05"]')).not.toBeNull();
    await input("#signedName", "  Synthetic Signer  ");
    await check("#agree-terms");
    expect(button("Confirm & Sign").disabled).toBe(false);
    await click("Confirm & Sign");
    expect(mock.sign).toHaveBeenCalledWith({
      signedName: "Synthetic Signer",
      signatureImage: undefined,
      signingUserAgent: navigator.userAgent,
    });
  });
});
