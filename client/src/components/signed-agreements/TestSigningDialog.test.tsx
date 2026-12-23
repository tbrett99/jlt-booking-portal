// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION, getCurrentAgreementFeeSchedule } from "@shared/agreement-fee-schedule";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

const mock = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  error: null as Error | null,
  testSigning: vi.fn(),
  mutationOptions: vi.fn(),
  reset: vi.fn(),
  refresh: vi.fn(),
  activate: vi.fn(),
  send: vi.fn(),
  sign: vi.fn(),
  evidence: vi.fn(),
  trackerRefresh: vi.fn(),
  emptyCanvas: false,
  feeData: null as any,
  feeError: null as Error | null,
  feeFetching: false,
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.error,
    refresh: mock.refresh,
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: { terms: { getAgreementEvidence: { query: mock.evidence } } },
    }),
    termsFees: {
      getFeeSchedule: { useQuery: () => ({ data: mock.feeData, error: mock.feeError, isFetching: mock.feeFetching }) },
    },
    terms: {
      getSigningTracker: {
        useQuery: () => ({
          data: {
            activeVersion: null,
            agents: [],
            signedCount: 0,
            totalCount: 0,
          },
          isLoading: false,
          refetch: mock.trackerRefresh,
        }),
      },
      getAgentSigningHistory: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
      testSigning: {
        useMutation: (options: unknown) => {
          mock.mutationOptions(options);
          return { mutateAsync: mock.testSigning, reset: mock.reset };
        },
      },
      sendVersion: {
        useMutation: () => ({ mutateAsync: mock.send, isPending: false }),
      },
      deactivateVersion: {
        useMutation: () => ({ mutateAsync: mock.activate, isPending: false }),
      },
      sign: {
        useMutation: () => ({ mutateAsync: mock.sign, isPending: false }),
      },
    },
  },
}));
// happy-dom lacks a canvas rendering context. Emulate only the external canvas
// package's public API; the real DrawnSignature controls and dialog stay mounted.
vi.mock("react-signature-canvas", async () => {
  const R = await import("react");
  return {
    default: R.forwardRef(({ onEnd, canvasProps }: any, ref: any) => {
      const drawn = R.useRef(false);
      R.useImperativeHandle(ref, () => ({
        clear: () => {
          drawn.current = false;
        },
        isEmpty: () => mock.emptyCanvas || !drawn.current,
        toDataURL: (type: string) => {
          if (type !== "image/png") throw new Error("PNG required");
          return "data:image/png;base64,c2lnbmF0dXJl";
        },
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
import { AgreementPdfUpload } from "./AgreementUi";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";
import AdminTermsTracker from "@/pages/admin/AdminTermsTracker";

const human = (role = "admin", id = 7) => ({
  id,
  role,
  name: "Synthetic Administrator",
  isActive: true,
  readOnly: false,
});
const original = "%PDF-1.7\nsynthetic original bytes";
const result = () => ({
  testOnly: true,
  signedPdfBase64: btoa("%PDF-1.7\nTEST signed bytes"),
  certificatePdfBase64: btoa("%PDF-1.7\nTEST certificate bytes"),
  originalSha256: "a".repeat(64),
  signedSha256: "b".repeat(64),
  certificateSha256: "c".repeat(64),
  originalPageCount: 2,
});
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
let mounted: boolean;
let created: MockInstance<typeof URL.createObjectURL>;
let revoked: MockInstance<typeof URL.revokeObjectURL>;
let close: ReturnType<typeof vi.fn>;
const render = (node: React.ReactNode) =>
  act(async () => {
    root.render(node);
  });
const show = (locked = false) =>
  render(
    <PortalSessionContext.Provider value={{ locked, retainedUser: mock.user }}>
      <TestSigningDialog onClose={close} />
    </PortalSessionContext.Provider>
  );
const button = (label: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    node => node.textContent?.trim() === label
  )!;
const generateLabel = "Generate TEST signed copy & certificate";
const downloads = () =>
  Array.from(document.querySelectorAll<HTMLAnchorElement>("a[download]"));
const businessIdentity = {
  businessType: "sole_trader",
  legalName: "Synthetic Legal Party",
  businessAddress: "123 Synthetic Business Street",
  signerRole: "Owner",
  authorityConfirmed: true,
};
const click = (label: string) =>
  act(async () => {
    button(label).click();
  });
async function input(selector: string, value: string) {
  const node = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      node.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function choose(
  file = new File([original], "terms.pdf", { type: "application/pdf" })
) {
  const node = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(node, "files", { configurable: true, value: [file] });
    node.dispatchEvent(new Event("change", { bubbles: true }));
    // Use the actual FileReader implementation, rather than mocking upload.
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}
const draw = () =>
  act(async () => {
    document
      .querySelector("canvas")!
      .dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
const consent = async () => {
  if (
    document.querySelector<HTMLInputElement>(
      "#test-business-identity-legal-name"
    )?.value === ""
  ) {
    await input(
      "#test-business-identity-legal-name",
      businessIdentity.legalName
    );
    await input(
      "#test-business-identity-business-address",
      businessIdentity.businessAddress
    );
    await input(
      "#test-business-identity-signer-role",
      businessIdentity.signerRole
    );
    await act(async () => {
      document
        .querySelector<HTMLInputElement>(
          "#test-business-identity-authority-confirmed"
        )!
        .click();
    });
  }
  await act(async () => {
    document.querySelector<HTMLButtonElement>("#test-signing-consent")!.click();
  });
};
async function ready() {
  await show();
  await choose();
  await input("#test-signing-version", "December test");
  await draw();
  await consent();
  expect(button(generateLabel).disabled).toBe(false);
}
const body = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.user = human();
  mock.loading = false;
  mock.error = null;
  mock.emptyCanvas = false;
  mock.feeData = getCurrentAgreementFeeSchedule();
  mock.feeError = null;
  mock.feeFetching = false;
  mock.testSigning.mockResolvedValue(result());
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  // Preserve unexpected errors; suppress only happy-dom's deliberately blocked
  // iframe loading diagnostic. No external network is permitted in this suite.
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
      throw new Error("External network forbidden");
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
  mounted = true;
});
afterEach(async () => {
  if (mounted)
    await act(async () => {
      root.unmount();
    });
  container.remove();
  expect(mock.activate).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.sign).not.toHaveBeenCalled();
  expect(mock.refresh).not.toHaveBeenCalled();
  expect(mock.trackerRefresh).not.toHaveBeenCalled();
  expect(window.localStorage.setItem).not.toHaveBeenCalled();
  expect(window.sessionStorage.setItem).not.toHaveBeenCalled();
  // Every issued memory URL must have been revoked on close/unmount/change.
  for (const item of created.mock.results) {
    if (item.type === "return")
      expect(revoked).toHaveBeenCalledWith(item.value);
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Private TestSigningDialog (actual mounted React)", () => {
  it("shows read-only fees before TEST consent without accepting an agreement", async () => {
    await show();
    const table = document.querySelector("table")!;
    expect(table).not.toBeNull();
    expect(table.textContent).toContain("£697.00");
    expect(table.textContent).toContain("£997.00");
    expect(table.textContent).toContain("£1,497.00");
    expect(table.textContent).toContain("£207.00");
    expect(table.querySelector("input, button, select")).toBeNull();
    expect(body()).toContain("All fees shown include VAT.");
    expect(body()).toContain(
      "already included in the totals above, not additional charges"
    );
    expect(body()).toContain("individually agreed discount or legacy rate");
    const consent = document.querySelector("#test-signing-consent")!;
    expect(
      table.compareDocumentPosition(consent) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(consent.parentElement!.textContent).toContain(
      "reviewed the membership fee schedule for this TEST only"
    );
    expect(consent.parentElement!.textContent).toContain(
      "not agreement to the fees or a membership agreement"
    );
    expect(button(generateLabel).disabled).toBe(true);
    expect(mock.testSigning).not.toHaveBeenCalled();
  });
  it("does not retry a stale fee conflict and asks for a manual current fee review", async () => {
    await ready();
    mock.testSigning.mockRejectedValue(
      new Error("CONFLICT: membership fees have changed")
    );
    await click(generateLabel);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    expect(mock.testSigning).toHaveBeenCalledTimes(1);
    expect(downloads()).toHaveLength(0);
    expect(body()).toContain(
      "Reload to review the current membership fee schedule"
    );
    expect(body()).toContain("No terms acceptance was recorded");
    expect(mock.mutationOptions).toHaveBeenCalledWith({
      retry: false,
      gcTime: 0,
    });
  });
  it("Terms Tracker opens the actual test dialog without publication, sends, signing records or refresh", async () => {
    await render(<AdminTermsTracker />);
    expect(
      document.querySelector('[data-testid="test-signing-dialog"]')
    ).toBeNull();
    expect(mock.mutationOptions).not.toHaveBeenCalled();
    await click("Test signing");
    expect(
      document.querySelector('[data-testid="test-signing-dialog"]')
    ).not.toBeNull();
    await choose();
    await input("#test-signing-version", "Tracker integration");
    await draw();
    await consent();
    await click(generateLabel);
    expect(mock.testSigning).toHaveBeenCalledTimes(1);
    expect(downloads()).toHaveLength(2);
    await click("Close test");
    expect(
      document.querySelector('[data-testid="test-signing-dialog"]')
    ).toBeNull();
  });
  it("Terms Tracker closes the private dialog on actor change and ignores that actor's late result", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await render(<AdminTermsTracker />);
    await click("Test signing");
    await choose();
    await input("#test-signing-version", "Tracker pending");
    await draw();
    await consent();
    await click(generateLabel);
    mock.user = human("admin", 8);
    await render(<AdminTermsTracker />);
    expect(
      document.querySelector('[data-testid="test-signing-dialog"]')
    ).toBeNull();
    await act(async () => {
      pending.resolve(result());
    });
    expect(downloads()).toHaveLength(0);
    await click("Test signing");
    expect(
      document.querySelector<HTMLInputElement>("#test-signing-version")!.value
    ).toBe("");
    expect(document.querySelector("iframe")).toBeNull();
  });
  it.each([
    ["agent", { role: "agent" }],
    ["bot", { isBot: true }],
    ["business staff", { businessStaffOnly: true }],
    ["read-only", { readOnly: true }],
    ["inactive", { isActive: false }],
    ["support", { supportImpersonation: true }],
    ["impersonated", { impersonatedBy: 9 }],
    ["password change", { mustChangePassword: true }],
    ["invalid actor", { id: 0 }],
  ])(
    "denies %s without mounting an upload, canvas or mutation",
    async (_name, changes) => {
      mock.user = { ...human(), ...changes };
      await show();
      expect(body()).toContain("requires your own unlocked full administrator");
      expect(document.querySelector('input[type="file"]')).toBeNull();
      expect(document.querySelector("canvas")).toBeNull();
      expect(mock.mutationOptions).not.toHaveBeenCalled();
      expect(mock.testSigning).not.toHaveBeenCalled();
    }
  );
  it.each([
    "anonymous",
    "loading",
    "auth error",
    "locked",
    "cookie impersonation",
  ])("denies a %s session", async condition => {
    if (condition === "anonymous") mock.user = null;
    if (condition === "loading") mock.loading = true;
    if (condition === "auth error") mock.error = new Error("Unauthorized");
    if (condition === "cookie impersonation")
      document.cookie = "is_impersonating=true; path=/";
    await show(condition === "locked");
    expect(document.querySelector("canvas")).toBeNull();
    expect(mock.mutationOptions).not.toHaveBeenCalled();
  });
  it.each(["admin", "super_admin"])(
    "allows %s with real test controls and original PDF preview",
    async role => {
      mock.user = human(role);
      await show();
      expect(
        document.querySelector<HTMLInputElement>("#test-signing-name")!.value
      ).toBe("Synthetic Administrator");
      expect(button(generateLabel).disabled).toBe(true);
      expect(body()).toContain("TEST ONLY — NOT ACCEPTED");
      expect(body()).toContain(
        "I understand this is a test; no terms acceptance will be recorded"
      );
      expect(body()).not.toContain("ready to publish");
      expect(body()).not.toContain("frozen");
      await choose();
      const iframe = document.querySelector(
        'iframe[title="Original PDF — private TEST preview"]'
      )!;
      expect(iframe.getAttribute("src")).toMatch(/^blob:/);
      expect(body()).toContain("ready for private TEST signing");
    }
  );
  it("requires version <=50, signer 3–200, genuine draw and explicit checkbox; clear disables generation", async () => {
    await show();
    await choose();
    await input("#test-signing-name", "ab");
    await input("#test-signing-version", "December test");
    await draw();
    await consent();
    expect(button(generateLabel).disabled).toBe(true);
    await input("#test-signing-name", "Edited Test Name");
    expect(button(generateLabel).disabled).toBe(false);
    await input("#test-signing-version", "v".repeat(51));
    expect(button(generateLabel).disabled).toBe(true);
    await input("#test-signing-version", "   ");
    expect(button(generateLabel).disabled).toBe(true);
    await input("#test-signing-version", "v".repeat(50));
    await input("#test-signing-name", "n".repeat(201));
    expect(button(generateLabel).disabled).toBe(true);
    await input("#test-signing-name", "Edited Test Name");
    await click("Clear signature");
    expect(button(generateLabel).disabled).toBe(true);
    await draw();
    await consent();
    expect(button(generateLabel).disabled).toBe(true);
    await consent();
    expect(button(generateLabel).disabled).toBe(false);
  });
  it("rechecks the actual canvas API rather than trusting a drawn state", async () => {
    await ready();
    mock.emptyCanvas = true;
    await click(generateLabel);
    expect(mock.testSigning).not.toHaveBeenCalled();
    expect(body()).toContain("Please draw a signature");
    expect(button(generateLabel).disabled).toBe(true);
  });
  it("rejects oversized, empty, non-PDF and fake-PDF actual uploads", async () => {
    await show();
    const oversized = new File([original], "large.pdf");
    Object.defineProperty(oversized, "size", { value: 10 * 1024 * 1024 + 1 });
    for (const file of [
      oversized,
      new File([], "empty.pdf"),
      new File([original], "bad.txt"),
    ]) {
      await choose(file);
      expect(body()).toContain("no larger than 10 MiB");
      expect(document.querySelector("iframe")).toBeNull();
    }
    await choose(new File(["not a PDF"], "fake.pdf"));
    expect(body()).toContain("not a readable PDF");
    expect(mock.testSigning).not.toHaveBeenCalled();
  });
  it("sends only the exact approved RPC payload and exposes both user-initiated TEST downloads", async () => {
    await ready();
    await input("#test-signing-name", "  Edited Test Signer  ");
    await input("#test-signing-version", "  Private December  ");
    await click(generateLabel);
    expect(mock.testSigning).toHaveBeenCalledTimes(1);
    expect(mock.testSigning).toHaveBeenCalledWith({
      pdfBase64: btoa(original),
      fileName: "terms.pdf",
      versionLabel: "Private December",
      signedName: "Edited Test Signer",
      signatureImage: "data:image/png;base64,c2lnbmF0dXJl",
      testConsent: true,
      businessIdentity,
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    expect(mock.mutationOptions).toHaveBeenCalledWith({
      retry: false,
      gcTime: 0,
    });
    expect(downloads()).toHaveLength(2);
    for (const link of downloads()) {
      expect(link.href).toMatch(/^blob:/);
      expect(link.download).toMatch(/^TEST-.*\.pdf$/);
      expect(link.rel).toContain("noopener");
      expect(link.getAttribute("target")).toBeNull();
    }
    expect(
      document
        .querySelector('iframe[title="TEST signed PDF preview"]')!
        .getAttribute("src")
    ).toMatch(/^blob:.*#page=3$/);
    expect(
      document
        .querySelector('iframe[title="TEST certificate PDF preview"]')!
        .getAttribute("src")
    ).toMatch(/^blob:/);
    expect(body()).toContain("terms NOT accepted");
    expect(body()).toContain("a".repeat(64));
    expect(mock.reset).toHaveBeenCalled();
  });
  it("disables all editable controls during generation and blocks synchronous double click", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await ready();
    await act(async () => {
      button(generateLabel).click();
      button(generateLabel).click();
    });
    expect(mock.testSigning).toHaveBeenCalledTimes(1);
    for (const node of Array.from(
      document.querySelectorAll<HTMLInputElement>("input")
    ))
      expect(node.disabled).toBe(true);
    expect(
      document.querySelector<HTMLButtonElement>('[role="checkbox"]')!.disabled
    ).toBe(true);
    expect(button("Clear signature").disabled).toBe(true);
    expect(button("Reset test").disabled).toBe(true);
    await act(async () => {
      pending.resolve(result());
    });
    expect(downloads()).toHaveLength(2);
    expect(button(generateLabel).disabled).toBe(false);
  });
  it("clears all previous output and URLs on failure; never automatically retries", async () => {
    await ready();
    await click(generateLabel);
    const previous = downloads().map(link => link.href);
    mock.testSigning.mockRejectedValue(new Error("Synthetic failure"));
    await click(generateLabel);
    expect(downloads()).toHaveLength(0);
    expect(document.querySelector("iframe")).toBeNull();
    expect(body()).toContain("No terms acceptance was recorded");
    expect(mock.testSigning).toHaveBeenCalledTimes(2);
    for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    expect(mock.testSigning).toHaveBeenCalledTimes(2);
  });
  it.each(["name", "version", "signature", "consent", "PDF"])(
    "invalidates previous success after changing %s",
    async field => {
      await ready();
      await click(generateLabel);
      const previous = downloads().map(link => link.href);
      if (field === "name") await input("#test-signing-name", "Changed Name");
      if (field === "version")
        await input("#test-signing-version", "Changed Version");
      if (field === "signature") await click("Clear signature");
      if (field === "consent") await consent();
      if (field === "PDF")
        await choose(new File([original], "replacement.pdf"));
      expect(downloads()).toHaveLength(0);
      expect(
        document.querySelector('iframe[title="TEST signed PDF preview"]')
      ).toBeNull();
      for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
    }
  );
  it("ignores a late response after an input revision changes, even if a synthetic event bypasses disabled controls", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await ready();
    await click(generateLabel);
    await input("#test-signing-name", "Changed while pending");
    const before = created.mock.calls.length;
    await act(async () => {
      pending.resolve(result());
    });
    expect(downloads()).toHaveLength(0);
    expect(created.mock.calls.length).toBe(before);
    expect(body()).not.toContain("TEST generated");
  });
  it.each([
    "actor",
    "role",
    "lock",
    "impersonation",
    "auth error",
    "unmount",
    "close",
  ])(
    "ignores late success after %s and revokes private previews",
    async change => {
      const pending = deferred<ReturnType<typeof result>>();
      mock.testSigning.mockReturnValue(pending.promise);
      await ready();
      await click(generateLabel);
      const issued = created.mock.results
        .filter(item => item.type === "return")
        .map(item => item.value);
      if (change === "actor") {
        mock.user = human("admin", 8);
        await show();
      }
      if (change === "role") {
        mock.user = human("agent");
        await show();
      }
      if (change === "lock") await show(true);
      if (change === "impersonation") {
        document.cookie = "is_impersonating=1; path=/";
        await show();
      }
      if (change === "auth error") {
        mock.error = new Error("Unauthorized");
        await show();
      }
      if (change === "unmount") {
        await act(async () => {
          root.unmount();
        });
        mounted = false;
      }
      if (change === "close") await click("Close test");
      for (const url of issued) expect(revoked).toHaveBeenCalledWith(url);
      const before = created.mock.calls.length;
      await act(async () => {
        pending.resolve(result());
      });
      expect(created.mock.calls.length).toBe(before);
      expect(downloads()).toHaveLength(0);
      if (change === "close") expect(close).toHaveBeenCalledTimes(1);
    }
  );
  it("ignores a late failure after a new actor mounts", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await ready();
    await click(generateLabel);
    mock.user = human("admin", 8);
    await show();
    await act(async () => {
      pending.reject(new Error("Old actor failure"));
    });
    expect(body()).not.toContain("could not be generated");
    expect(downloads()).toHaveLength(0);
  });
  it.each(["actor", "role", "lock"])(
    "removes existing successful links immediately on %s change",
    async change => {
      await ready();
      await click(generateLabel);
      const previous = downloads().map(link => link.href);
      if (change === "actor") mock.user = human("super_admin", 8);
      if (change === "role") mock.user = human("agent");
      await show(change === "lock");
      expect(downloads()).toHaveLength(0);
      for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
    }
  );
  it("reset clears PDF, signature, consent, output and private URLs, restoring only the admin name", async () => {
    await ready();
    await input("#test-signing-name", "Edited Name");
    await click(generateLabel);
    const previous = downloads().map(link => link.href);
    await click("Reset test");
    expect(downloads()).toHaveLength(0);
    expect(document.querySelector("iframe")).toBeNull();
    expect(
      document.querySelector<HTMLInputElement>("#test-signing-name")!.value
    ).toBe("Synthetic Administrator");
    expect(
      document.querySelector<HTMLInputElement>("#test-signing-version")!.value
    ).toBe("");
    expect(
      document.querySelector('[role="checkbox"]')!.getAttribute("data-state")
    ).toBe("unchecked");
    expect(button(generateLabel).disabled).toBe(true);
    for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
  });
  it.each(["close button", "escape"])(
    "cleans successful PDFs on %s without requiring the parent to unmount",
    async method => {
      await ready();
      await click(generateLabel);
      const previous = downloads().map(link => link.href);
      if (method === "close button") await click("Close");
      else
        await act(async () => {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          );
        });
      expect(close).toHaveBeenCalledTimes(1);
      expect(downloads()).toHaveLength(0);
      for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
    }
  );
  it.each([
    ["not TEST", { testOnly: false }],
    [
      "external signed URL",
      { signedPdfBase64: "https://example.test/file.pdf" },
    ],
    ["non-PDF certificate", { certificatePdfBase64: btoa("plain text") }],
    ["malformed base64", { signedPdfBase64: "%PDF-not-base64" }],
    ["invalid hash", { originalSha256: "invalid" }],
    ["invalid page count", { originalPageCount: 0 }],
  ])(
    "fails closed on %s output, including partial URL creation",
    async (_label, fields) => {
      mock.testSigning.mockResolvedValue({ ...result(), ...fields });
      await ready();
      await click(generateLabel);
      expect(downloads()).toHaveLength(0);
      expect(document.querySelector("iframe")).toBeNull();
      expect(body()).toContain("TEST copies could not be generated");
    }
  );
  it.each(["signedPdfBase64", "certificatePdfBase64"])(
    "rejects %s over the decoded 20 MiB cap",
    async field => {
      mock.testSigning.mockResolvedValue({
        ...result(),
        [field]: btoa("%PDF-" + "x".repeat(20 * 1024 * 1024)),
      });
      await ready();
      await click(generateLabel);
      expect(downloads()).toHaveLength(0);
      expect(body()).toContain("TEST copies could not be generated");
    }
  );
  it("preserves the original publish-mode default wording and controls", async () => {
    await render(<AgreementPdfUpload onChange={() => undefined} />);
    expect(body()).toContain("These exact bytes will be frozen for signing");
    await choose();
    expect(body()).toContain("terms.pdf ready to publish.");
    expect(
      document.querySelector<HTMLInputElement>("#agreement-pdf")!.accept
    ).toBe(".pdf,application/pdf");
  });
  it("keeps phone and desktop dialog, iframe, scroll body and footer bounded in component CSS", async () => {
    await show();
    const dialog = document.querySelector<HTMLElement>(
      '[data-testid="test-signing-dialog"]'
    )!;
    expect(dialog.style.maxHeight).toBe("calc(100dvh - 1rem)");
    expect(dialog.style.maxWidth).toBe("calc(100vw - 1rem)");
    const source = readFileSync(
      "client/src/components/signed-agreements/TestSigningDialog.tsx",
      "utf8"
    );
    expect(source).toContain("clamp(200px, 40dvh, 480px)");
    expect(source).toContain("min-h-0 overflow-y-auto overscroll-contain");
    expect(source).toContain("shrink-0 flex-col gap-2 border-t");
    expect(source).not.toMatch(
      /localStorage|sessionStorage|window\.open|\.click\(\)/
    );
  });
});

describe("Private TEST managed-fee review freshness", () => {
  it.each(["missing", "error", "fetching"])("does not substitute compiled fees when the server fee response is %s", async state => {
    if (state === "missing") mock.feeData = null;
    if (state === "error") mock.feeError = new Error("Synthetic read failure");
    if (state === "fetching") mock.feeFetching = true;
    await show();
    await choose();
    await input("#test-signing-version", "Future fee test");
    await draw();
    expect(button(generateLabel).disabled).toBe(true);
    expect(body()).toContain("membership fee schedule is unavailable");
    expect(mock.testSigning).not.toHaveBeenCalled();
  });
  it("clears successful private URLs and requires a fresh signature and TEST acknowledgment when fees change", async () => {
    await ready();
    await click(generateLabel);
    const previous = downloads().map(link => link.href);
    mock.feeData = { ...getCurrentAgreementFeeSchedule(), version: "membership-fees-2027-01-01-synthetic" };
    await show();
    expect(downloads()).toHaveLength(0);
    for (const url of previous) expect(revoked).toHaveBeenCalledWith(url);
    expect(button(generateLabel).disabled).toBe(true);
    expect(document.querySelector("#test-signing-consent")!.getAttribute("data-state")).toBe("unchecked");
    await draw();
    await consent();
    expect(button(generateLabel).disabled).toBe(false);
    await click(generateLabel);
    expect(mock.testSigning.mock.calls.at(-1)![0].feeScheduleVersion).toBe("membership-fees-2027-01-01-synthetic");
  });
  it("discards an old late TEST result when the reviewed server fee version changes", async () => {
    const pending = deferred<ReturnType<typeof result>>();
    mock.testSigning.mockReturnValue(pending.promise);
    await ready();
    await click(generateLabel);
    mock.feeData = { ...getCurrentAgreementFeeSchedule(), version: "membership-fees-2027-01-01-synthetic" };
    await show();
    const before = created.mock.calls.length;
    await act(async () => pending.resolve(result()));
    expect(downloads()).toHaveLength(0);
    expect(created.mock.calls.length).toBe(before);
    expect(body()).not.toContain("TEST generated");
  });
});
