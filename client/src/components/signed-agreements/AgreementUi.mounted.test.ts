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
  authLoading: false,
  authError: null as Error | null,
  topLevel: false,
  sessions: {} as Record<string, any>,
  sessionError: null as Error | null,
  sessionQueries: vi.fn(),
  startJoin: vi.fn(),
  payJoin: vi.fn(),
  applyCode: vi.fn(),
  token: "token-one",
  template: null as any,
  contract: null as any,
  invite: null as any,
  tracker: null as any,
  history: [] as any[],
  status: vi.fn(),
  evidence: vi.fn(),
  signTerms: vi.fn(),
  signJoin: vi.fn(),
  signInvite: vi.fn(),
  signCrm: vi.fn(),
  publish: vi.fn(),
  deactivate: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { success: mock.success, error: mock.error },
}));
vi.mock("wouter", async importOriginal => {
  const actual = await importOriginal<typeof import("wouter")>();
  return {
    ...actual,
    // Existing isolated page tests retain their token fixture. Top-level flow
    // regressions use real route hooks and the window URL, not a mocked step.
    useSearch: () =>
      mock.topLevel ? actual.useSearch() : `token=${mock.token}`,
    useParams: () =>
      mock.topLevel ? actual.useParams() : { token: mock.token },
    useLocation: () =>
      mock.topLevel ? actual.useLocation() : ["/join", vi.fn()],
    Link: ({ children, ...props }: any) =>
      React.createElement("a", props, children),
  };
});
vi.mock("@/components/ui/dialog", () => ({
  useDialogComposition: () => null,
  Dialog: ({ children, open }: any) =>
    open ? React.createElement("section", { role: "dialog" }, children) : null,
  DialogContent: ({ children }: any) =>
    React.createElement("div", {}, children),
  DialogHeader: ({ children }: any) =>
    React.createElement("header", {}, children),
  DialogTitle: ({ children }: any) => React.createElement("h2", {}, children),
  DialogDescription: ({ children }: any) =>
    React.createElement("p", {}, children),
  DialogFooter: ({ children }: any) =>
    React.createElement("footer", {}, children),
}));
// Canvas rendering is not supplied by happy-dom. Keep the real page's draw/clear
// controls mounted and emulate the canvas package's public API and pen-end event.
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
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      auth: { me: { setData: vi.fn(), invalidate: vi.fn() } },
      client: {
        terms: {
          getAgreementEvidence: { query: mock.evidence },
          getStatus: { query: mock.status },
          getAgentSigningHistory: { query: async () => mock.history },
        },
      },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: mock.user,
          isLoading: mock.authLoading,
          error: mock.authError,
          refetch: mock.refresh,
        }),
      },
      logout: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
    },
    terms: {
      getSigningTracker: {
        useQuery: () => ({
          data: mock.tracker,
          isLoading: false,
          refetch: mock.refresh,
        }),
      },
      getAgentSigningHistory: {
        useQuery: () => ({ data: mock.history, isLoading: false }),
      },
      sign: {
        useMutation: () => ({ mutateAsync: mock.signTerms, isPending: false }),
      },
      sendVersion: {
        useMutation: () => ({ mutateAsync: mock.publish, isPending: false }),
      },
      deactivateVersion: {
        useMutation: () => ({ mutateAsync: mock.deactivate, isPending: false }),
      },
    },
    join: {
      startSession: {
        useMutation: () => ({ mutateAsync: mock.startJoin, isPending: false }),
      },
      getSession: {
        useQuery: (input: any, options: any) => {
          mock.sessionQueries(input, options);
          return {
            data:
              options?.enabled === false
                ? undefined
                : mock.sessions[input.sessionToken],
            error: options?.enabled === false ? null : mock.sessionError,
          };
        },
      },
      getPricing: {
        useQuery: () => ({
          data: {
            feeSchedule: getCurrentAgreementFeeSchedule(),
            feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
            joiningFeePence: 69700,
            joiningFees: { solo: 69700, duo: 99700, trio: 149700 },
            tiers: (["business_class", "first_class"] as const).map(tier => ({
              tier,
              label: tier === "business_class" ? "Business Class" : "First Class",
              types: getCurrentAgreementFeeSchedule().prices.map((row, index) => ({
                type: row.membershipType,
                label: row.membershipType,
                memberCount: index + 1,
                joiningFeePence: row.joiningFeePence,
                monthlyPence: tier === "business_class"
                  ? row.businessClassMonthlyPence
                  : row.firstClassMonthlyPence,
              })),
            })),
          },
          isLoading: false,
        }),
      },
      initiatePayment: {
        useMutation: () => ({ mutateAsync: mock.payJoin, isPending: false }),
      },
      applyDiscountCode: {
        useMutation: () => ({ mutateAsync: mock.applyCode, isPending: false }),
      },
      sendTeamInvite: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      setPassword: {
        useMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
      },
      getContractTemplate: {
        useQuery: () => ({ data: mock.template, isLoading: false }),
      },
      getInvite: { useQuery: () => ({ data: mock.invite, isLoading: false }) },
      signContract: {
        useMutation: () => ({ mutateAsync: mock.signJoin, isPending: false }),
      },
      acceptInvite: {
        useMutation: () => ({ mutateAsync: mock.signInvite, isPending: false }),
      },
    },
    crm: {
      contracts: {
        getByToken: {
          useQuery: () => ({ data: mock.contract, isLoading: false }),
        },
        sign: {
          useMutation: () => ({ mutateAsync: mock.signCrm, isPending: false }),
        },
      },
      agentCrm: {
        uploadIdDoc: {
          useMutation: () => ({ mutate: vi.fn(), isPending: false }),
        },
      },
    },
  },
}));

import {
  AgreementEvidenceList,
  AgreementPdfUpload,
  SigningPdfViewer,
  useAgreementActor,
  useAgreementEvidence,
  useSigningPdf,
} from "./AgreementUi";
import { TermsSigningBanner } from "../TermsSigningBanner";
import { OwnSignedAgreementDownloads } from "@/pages/TermsAndPolicies";
import AdminTermsTracker from "@/pages/admin/AdminTermsTracker";
import JoinFlow, { ContractStep } from "@/pages/JoinFlow";
import JoinAccept from "@/pages/JoinAccept";
import SignContract from "@/pages/crm/SignContract";
import { DocsTab } from "@/pages/crm/AgentCrm";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

const h = React.createElement;
const human = (role = "agent", id = 42) => ({
  id,
  role,
  isActive: true,
  portalStatus: "active",
  readOnly: false,
});
const hash = "a".repeat(64);
const documentOne = {
  templateId: 7,
  documentSha256: hash,
  pdfBase64: btoa("%PDF-1.7\nexact original bytes"),
  name: "December contract",
  feeSchedule: getCurrentAgreementFeeSchedule(),
};
const evidence = (source = "terms", sourceId = 18) => ({
  id: `${source}-${sourceId}`,
  source,
  sourceId,
  versionLabel: "December agreement",
  signedName: "Synthetic Agent",
  signedAt: "2026-12-22T10:00:00Z",
  signedTermsUrl: `/api/agreement-evidence/${source}-${sourceId}/signed`,
  certificateUrl: `/api/agreement-evidence/${source}-${sourceId}/certificate`,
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
let created: ReturnType<typeof vi.fn>;
let revoked: ReturnType<typeof vi.fn>;
let next: ReturnType<typeof vi.fn>;
const render = (node: React.ReactNode) =>
  act(async () => {
    root.render(node);
  });
const button = (label: string) =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
    node => node.textContent?.trim() === label
  )!;
const click = (label: string) =>
  act(async () => {
    button(label).click();
  });
const checkbox = () =>
  container.querySelector<HTMLButtonElement>(
    "#agree-terms, #contract-consent, #agree"
  )!;
const businessIdentity = {
  businessType: "sole_trader",
  legalName: "Synthetic Legal Party",
  businessAddress: "123 Synthetic Business Street",
  signerRole: "Owner",
  authorityConfirmed: true,
};
async function input(selector: string, value: string) {
  const node = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector
  )!;
  await act(async () => {
    const prototype =
      node.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function draw() {
  await act(async () => {
    container
      .querySelector("canvas")!
      .dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
}
async function consent() {
  const prefix = container.querySelector("#terms-business-identity-legal-name")
    ? "terms-business-identity"
    : "business-identity";
  if (
    container.querySelector<HTMLInputElement>(`#${prefix}-legal-name`)
      ?.value === ""
  ) {
    await input(`#${prefix}-legal-name`, businessIdentity.legalName);
    await input(
      `#${prefix}-business-address`,
      businessIdentity.businessAddress
    );
    await input(`#${prefix}-signer-role`, businessIdentity.signerRole);
    await act(async () => {
      container
        .querySelector<HTMLInputElement>(`#${prefix}-authority-confirmed`)!
        .click();
    });
  }
  await act(async () => {
    checkbox().click();
  });
}
function ScopedDownloads({ userId }: { userId: number }) {
  const actor = useAgreementActor();
  const data = useAgreementEvidence(userId, actor.fullAdmin, actor.key);
  return h(AgreementEvidenceList, data);
}
function Pdf({ document = documentOne, actor = "owner" }: any) {
  const url = useSigningPdf(document, actor);
  return h(SigningPdfViewer, {
    url,
    label: "Exact contract",
    hash: document?.documentSha256,
  });
}
const readers: any[] = [];
class ControlledReader {
  result: string | null = null;
  onload: null | (() => void) = null;
  onerror: null | (() => void) = null;
  readAsDataURL(file: File) {
    readers.push({ reader: this, file });
  }
  finish(bytes = "%PDF-1.7\noriginal") {
    this.result = `data:application/pdf;base64,${btoa(bytes)}`;
    this.onload?.();
  }
}
async function choose(file: File) {
  const node = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(node, "files", { configurable: true, value: [file] });
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Network forbidden in synthetic UI tests");
    })
  );
  (window as any).happyDOM.settings.disableIframePageLoading = true;
  const originalError = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (
      args[0] instanceof Error &&
      args[0].message.includes("Iframe page loading is disabled")
    )
      return;
    originalError(...args);
  });
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  mock.user = human();
  mock.authLoading = false;
  mock.authError = null;
  mock.token = "token-one";
  mock.topLevel = false;
  mock.sessions = {};
  mock.sessionError = null;
  localStorage.clear();
  window.history.replaceState(null, "", "/join");
  mock.startJoin.mockResolvedValue({
    sessionToken: mock.token,
    step: "contract",
    isResumed: false,
  });
  // Provider handoff is mocked and denied by default: no tests may contact GC
  // or accidentally navigate to a hosted payment page.
  mock.payJoin.mockRejectedValue(new Error("Synthetic provider blocked"));
  mock.template = { ...documentOne };
  mock.contract = {
    ...documentOne,
    contractId: 10,
    prospectId: 20,
    alreadySigned: false,
  };
  mock.invite = { teamName: "Synthetic Team", leaderName: "Synthetic Leader" };
  mock.tracker = {
    activeVersion: {
      id: 18,
      versionLabel: "December agreement",
      documentUrl: "/api/agreement-versions/terms/18/original",
    },
    agents: [42, 43].map(id => ({
      id,
      name: `Agent ${id}`,
      email: `agent${id}@example.test`,
      hasSigned: true,
      termsVersionId: 18,
      signingId: id,
      signedAt: new Date(),
      signedName: `Agent ${id}`,
    })),
    signedCount: 2,
    totalCount: 2,
  };
  mock.history = [];
  mock.status.mockResolvedValue({
    hasActiveTerm: true,
    hasSigned: false,
    activeVersion: {
      id: 18,
      versionLabel: "December agreement",
      documentSha256: hash,
      documentUrl: "/api/agreement-versions/terms/18/original",
      feeSchedule: getCurrentAgreementFeeSchedule(),
    },
  });
  mock.evidence.mockResolvedValue([evidence()]);
  mock.signTerms.mockResolvedValue({ success: true });
  mock.signJoin.mockResolvedValue({ success: true });
  mock.signInvite.mockResolvedValue({ success: true });
  mock.signCrm.mockResolvedValue({ hasPaymentUrl: false });
  mock.publish.mockResolvedValue({ success: true });
  let number = 0;
  created = vi.fn(() => `blob:synthetic-${++number}`);
  revoked = vi.fn();
  vi.stubGlobal("FileReader", ControlledReader);
  vi.spyOn(URL, "createObjectURL").mockImplementation(created);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoked);
  readers.length = 0;
  next = vi.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("mounted exact agreement UI", () => {
  it("renders server-issued PDF bytes and revokes on template, actor and unmount changes", async () => {
    await render(h(Pdf));
    expect(container.querySelector("iframe")!.src).toBe("blob:synthetic-1");
    expect((created.mock.calls[0][0] as Blob).type).toBe("application/pdf");
    await render(
      h(Pdf, {
        document: {
          ...documentOne,
          templateId: 8,
          documentSha256: "b".repeat(64),
        },
      })
    );
    expect(revoked).toHaveBeenCalledWith("blob:synthetic-1");
    await render(h(Pdf, { actor: "other" }));
    expect(revoked).toHaveBeenCalledWith("blob:synthetic-2");
    await render(null);
    expect(revoked).toHaveBeenCalledWith("blob:synthetic-3");
  });
  it("does not fall back to an unbound public PDF URL", async () => {
    await render(
      h(Pdf, {
        document: {
          templateId: 7,
          pdfUrl: "https://public.example.test/wrong.pdf",
        },
      })
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(created).not.toHaveBeenCalled();
  });
  it("downloads only genuine own-agent evidence, never anonymous, delegate, bot or impersonation evidence", async () => {
    for (const user of [
      null,
      human("admin"),
      { ...human(), businessStaffOnly: true },
      { ...human(), id: -1 },
      { ...human(), supportImpersonation: {} },
      { ...human(), readOnly: true },
    ]) {
      mock.user = user;
      await render(h(OwnSignedAgreementDownloads));
      expect(mock.evidence).not.toHaveBeenCalled();
      expect(container.querySelector("a")).toBeNull();
    }
    mock.user = human();
    await render(h(OwnSignedAgreementDownloads));
    expect(mock.evidence).toHaveBeenCalledWith({});
    expect(mock.evidence).toHaveBeenCalledTimes(1);
    expect(container.querySelector('a[href$="/signed"]')).not.toBeNull();
    expect(container.querySelector('a[href$="/certificate"]')).not.toBeNull();
  });
  it.each(["actor", "selection", "lock", "unmount"])(
    "ignores a late download response after %s changes",
    async kind => {
      mock.user = human("admin", 7);
      const late = deferred<any[]>();
      mock.evidence.mockReturnValueOnce(late.promise);
      await render(h(ScopedDownloads, { userId: 42 }));
      if (kind === "actor") {
        mock.user = human("admin", 8);
        mock.evidence.mockResolvedValue([]);
        await render(h(ScopedDownloads, { userId: 42 }));
      }
      if (kind === "selection") {
        mock.evidence.mockResolvedValue([]);
        await render(h(ScopedDownloads, { userId: 43 }));
      }
      if (kind === "lock")
        await render(
          h(
            PortalSessionContext.Provider,
            { value: { locked: true, retainedUser: mock.user } },
            h(ScopedDownloads, { userId: 42 })
          )
        );
      if (kind === "unmount") await render(null);
      await act(async () => late.resolve([evidence("crm", 99)]));
      expect(container.querySelector('a[href*="crm-99"]')).toBeNull();
    }
  );
  it("fetches the tracker only for the selected agent, not per row, and preserves legacy record-only certificates", async () => {
    mock.user = human("super_admin", 7);
    mock.evidence.mockResolvedValue([]);
    await render(h(AdminTermsTracker));
    expect(mock.evidence).not.toHaveBeenCalled();
    await click("Signed agreements");
    expect(mock.evidence).toHaveBeenCalledWith({ userId: 42 });
    expect(mock.evidence).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("No saved signed PDF");
    expect(container.querySelector('a[href$="/signed"]')).toBeNull();
    await click("Legacy signing certificate (record only)");
    expect(container.textContent).toContain("Legacy Signing Certificate");
    expect(button("Print / Save as PDF")).toBeDefined();
  });
  it("fetches once for selected CRM Documents and matches terms by version ID rather than signing row ID", async () => {
    mock.user = human("admin", 7);
    mock.history = [
      {
        id: 99,
        termsVersionId: 18,
        versionLabel: "December agreement",
        signedAt: new Date(),
        signedName: "Synthetic Agent",
      },
      { id: 18, termsVersionId: 17, versionLabel: "Older agreement" },
    ];
    mock.evidence.mockResolvedValue([
      evidence(),
      evidence("join", 55),
      evidence("invite", 56),
      evidence("crm", 57),
    ]);
    await render(
      h(DocsTab, {
        userId: 42,
        profile: null,
        contractData: null,
        onRefresh: vi.fn(),
      })
    );
    expect(mock.evidence).toHaveBeenCalledWith({ userId: 42 });
    expect(mock.evidence).toHaveBeenCalledTimes(1);
    const termsLink = container.querySelector('a[href*="terms-18/signed"]')!;
    expect(termsLink.closest(".rounded-lg.border.p-4")?.textContent).toContain(
      "December agreement"
    );
    expect(container.querySelectorAll('a[href$="/signed"]')).toHaveLength(4);
    await render(
      h(DocsTab, {
        userId: 42,
        profile: null,
        contractData: null,
        onRefresh: vi.fn(),
      })
    );
    expect(mock.evidence).toHaveBeenCalledTimes(1);
  });
  it("requires uploaded exact PDF on publish and sends its bytes and filename without a guessed date", async () => {
    mock.user = human("admin", 7);
    await render(h(AdminTermsTracker));
    await click("Send New Version");
    expect(button("Activate & Send").disabled).toBe(true);
    await input("#versionLabel", "Frozen December terms");
    await choose(
      new File(["%PDF-1.7"], "terms.pdf", { type: "application/pdf" })
    );
    await act(async () => readers[0].reader.finish());
    expect(button("Activate & Send").disabled).toBe(false);
    await click("Activate & Send");
    expect(mock.publish).toHaveBeenCalledWith({
      versionLabel: "Frozen December terms",
      pdfBase64: btoa("%PDF-1.7\noriginal"),
      fileName: "terms.pdf",
      description: undefined,
      deadline: undefined,
    });
  });
  it("rejects oversized uploads and stale file reads after replacement or unmount", async () => {
    const changed = vi.fn();
    await render(h(AgreementPdfUpload, { onChange: changed }));
    const large = new File(["pdf"], "large.pdf");
    Object.defineProperty(large, "size", { value: 10 * 1024 * 1024 + 1 });
    await choose(large);
    expect(readers).toHaveLength(0);
    expect(container.textContent).toContain("no larger than 10 MiB");
    await choose(new File(["pdf"], "first.pdf"));
    await choose(new File(["pdf"], "second.pdf"));
    await act(async () => readers[0].reader.finish());
    expect(changed).not.toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "first.pdf" })
    );
    await act(async () => readers[1].reader.finish());
    expect(changed).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "second.pdf" })
    );
    await choose(new File(["pdf"], "third.pdf"));
    await render(null);
    await act(async () => readers[2].reader.finish());
    expect(changed).not.toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "third.pdf" })
    );
  });
  it("frozen banner reviews exact version, requires drawn signature, clear removes readiness and binds submission", async () => {
    await render(h(TermsSigningBanner));
    await click("Review & Sign");
    expect(container.querySelector("iframe")!.getAttribute("src")).toBe(
      "/api/agreement-versions/terms/18/original"
    );
    expect(container.textContent).not.toContain("12 May 2026");
    expect(container.querySelector('a[href*="2026-05"]')).toBeNull();
    await input("#signedName", "Synthetic Agent");
    await consent();
    expect(button("Confirm & Sign").disabled).toBe(true);
    await draw();
    expect(button("Confirm & Sign").disabled).toBe(false);
    await click("Clear signature");
    expect(button("Confirm & Sign").disabled).toBe(true);
    await draw();
    await click("Confirm & Sign");
    expect(mock.signTerms).toHaveBeenCalledWith(
      expect.objectContaining({
        termsVersionId: 18,
        documentSha256: hash,
        consentConfirmed: true,
        signedName: "Synthetic Agent",
        feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
        signatureImage: "data:image/png;base64,c2lnbmF0dXJl",
      })
    );
  });
  it("legacy banner keeps typed acceptance with no drawn signature or invented evidence binding", async () => {
    mock.status.mockResolvedValue({
      hasActiveTerm: true,
      hasSigned: false,
      activeVersion: { id: 3, versionLabel: "Legacy May agreement" },
    });
    await render(h(TermsSigningBanner));
    await click("Review & Sign");
    expect(container.querySelector("canvas")).toBeNull();
    expect(container.querySelector('a[href*="2026-05"]')).not.toBeNull();
    await input("#signedName", "Synthetic Agent");
    await consent();
    await click("Confirm & Sign");
    expect(mock.signTerms.mock.calls[0][0]).not.toHaveProperty(
      "termsVersionId"
    );
    expect(mock.signTerms.mock.calls[0][0].signatureImage).toBeUndefined();
    expect(container.querySelector("table")).toBeNull();
    expect(mock.signTerms.mock.calls[0][0]).not.toHaveProperty(
      "feeScheduleVersion"
    );
  });
  it.each(["join", "invite", "crm"])(
    "%s signs exact server bytes with binding and explicit consent but no client contract snapshot",
    async kind => {
      const page =
        kind === "join"
          ? h(ContractStep, {
              sessionToken: mock.token,
              onNext: next,
              onBack: vi.fn(),
            })
          : kind === "invite"
            ? h(JoinAccept)
            : h(SignContract);
      const label =
        kind === "join"
          ? "Sign & Continue to Payment"
          : kind === "invite"
            ? "Sign & Accept Invitation"
            : "Sign & Proceed to Payment";
      const mutation =
        kind === "join"
          ? mock.signJoin
          : kind === "invite"
            ? mock.signInvite
            : mock.signCrm;
      await render(page);
      expect(container.querySelector("iframe")!.src).toContain(
        "blob:synthetic"
      );
      await input(kind === "crm" ? "input" : "#signerName", "Synthetic Agent");
      await input(
        kind === "crm" ? "textarea" : "#signerAddress",
        "123 Synthetic Street"
      );
      await draw();
      expect(button(label).disabled).toBe(true);
      await consent();
      expect(button(label).disabled).toBe(false);
      await click(label);
      expect(mutation).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 7,
          documentSha256: hash,
          consentConfirmed: true,
          signerName: "Synthetic Agent",
          feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
        })
      );
      expect(mutation.mock.calls[0][0]).not.toHaveProperty(
        "contractTextSnapshot"
      );
      if (kind === "join") expect(next).toHaveBeenCalledTimes(1);
    }
  );
  it.each(["join", "invite", "crm"])(
    "%s remains read-only during support impersonation",
    async kind => {
      mock.user = { ...human(), supportImpersonation: { actorId: 7 } };
      await render(
        kind === "join"
          ? h(ContractStep, {
              sessionToken: mock.token,
              onNext: next,
              onBack: vi.fn(),
            })
          : kind === "invite"
            ? h(JoinAccept)
            : h(SignContract)
      );
      expect(container.textContent).toContain("read-only");
      expect(
        Array.from(container.querySelectorAll("button"))
          .filter(node => node.textContent?.includes("Sign &"))
          .every(node => node.disabled)
      ).toBe(true);
      expect(mock.signJoin).not.toHaveBeenCalled();
      expect(mock.signInvite).not.toHaveBeenCalled();
      expect(mock.signCrm).not.toHaveBeenCalled();
    }
  );
  it("does not advance join after an in-flight signature's actor changes", async () => {
    const late = deferred<any>();
    mock.signJoin.mockReturnValueOnce(late.promise);
    const page = h(ContractStep, {
      sessionToken: mock.token,
      onNext: next,
      onBack: vi.fn(),
    });
    await render(page);
    await input("#signerName", "Synthetic Agent");
    await input("#signerAddress", "123 Synthetic Street");
    await draw();
    await consent();
    await click("Sign & Continue to Payment");
    mock.user = human("agent", 43);
    await render(
      h(ContractStep, {
        sessionToken: mock.token,
        onNext: next,
        onBack: vi.fn(),
      })
    );
    await act(async () => late.resolve({ success: true }));
    expect(next).not.toHaveBeenCalled();
    expect(mock.signJoin).toHaveBeenCalledTimes(1);
    expect(checkbox().getAttribute("data-state")).toBe("unchecked");
  });
  it.each(["version", "lock", "unmount"])(
    "does not accept a stale terms-signing completion after %s changes",
    async kind => {
      const late = deferred<any>();
      mock.signTerms.mockReturnValueOnce(late.promise);
      await render(h(TermsSigningBanner));
      await click("Review & Sign");
      await input("#signedName", "Synthetic Agent");
      await draw();
      await consent();
      await click("Confirm & Sign");
      if (kind === "version") {
        mock.status.mockResolvedValue({
          hasActiveTerm: true,
          hasSigned: false,
          activeVersion: {
            id: 19,
            versionLabel: "Changed agreement",
            documentSha256: "b".repeat(64),
            documentUrl: "/api/agreement-versions/terms/19/original",
          },
        });
        mock.user = human("agent", 43);
        await render(h(TermsSigningBanner));
      }
      if (kind === "lock")
        await render(
          h(
            PortalSessionContext.Provider,
            { value: { locked: true, retainedUser: mock.user } },
            h(TermsSigningBanner)
          )
        );
      if (kind === "unmount") await render(null);
      await act(async () => late.resolve({ success: true }));
      expect(mock.success).not.toHaveBeenCalled();
      expect(mock.signTerms).toHaveBeenCalledTimes(1);
    }
  );
  it("resets join consent and drawn signature when the frozen template changes without automatically signing again", async () => {
    await render(
      h(ContractStep, {
        sessionToken: mock.token,
        onNext: next,
        onBack: vi.fn(),
      })
    );
    await input("#signerName", "Synthetic Agent");
    await input("#signerAddress", "123 Synthetic Street");
    await draw();
    await consent();
    mock.template = {
      ...documentOne,
      templateId: 8,
      documentSha256: "b".repeat(64),
    };
    await render(
      h(ContractStep, {
        sessionToken: mock.token,
        onNext: next,
        onBack: vi.fn(),
      })
    );
    expect(button("Sign & Continue to Payment").disabled).toBe(true);
    expect(checkbox().getAttribute("data-state")).toBe("unchecked");
    expect(mock.signJoin).not.toHaveBeenCalled();
    expect(revoked).toHaveBeenCalledWith("blob:synthetic-1");
  });
});

const signingPage = (kind: string) =>
  kind === "join"
    ? h(ContractStep, {
        sessionToken: mock.token,
        onNext: next,
        onBack: vi.fn(),
      })
    : kind === "invite"
      ? h(JoinAccept)
      : kind === "crm"
        ? h(SignContract)
        : h(TermsSigningBanner);
const signingLabel = (kind: string) =>
  kind === "join"
    ? "Sign & Continue to Payment"
    : kind === "invite"
      ? "Sign & Accept Invitation"
      : kind === "crm"
        ? "Sign & Proceed to Payment"
        : "Confirm & Sign";
const signingMutation = (kind: string) =>
  kind === "join"
    ? mock.signJoin
    : kind === "invite"
      ? mock.signInvite
      : kind === "crm"
        ? mock.signCrm
        : mock.signTerms;
async function completeSigningInputs(kind: string) {
  await input(
    kind === "terms" ? "#signedName" : kind === "crm" ? "input" : "#signerName",
    "Synthetic Agent"
  );
  if (kind !== "terms")
    await input(
      kind === "crm" ? "textarea" : "#signerAddress",
      "123 Synthetic Street"
    );
  await draw();
  await consent();
}
describe("mounted membership fee review and signing", () => {
  it.each(["terms", "join", "invite", "crm"])(
    "%s shows the full read-only fee disclosure before consent and submits its reviewed version",
    async kind => {
      await render(signingPage(kind));
      if (kind === "terms") await click("Review & Sign");
      const table = container.querySelector("table")!;
      expect(table).not.toBeNull();
      expect(table.textContent).toContain("£697.00");
      expect(table.textContent).toContain("£997.00");
      expect(table.textContent).toContain("£1,497.00");
      expect(table.textContent).toContain("£207.00");
      expect(table.querySelector("input, button, select")).toBeNull();
      expect(
        table.compareDocumentPosition(checkbox()) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(container.textContent).toContain("All fees shown include VAT.");
      expect(container.textContent).toContain(
        "individually agreed discount or legacy rate"
      );
      expect(checkbox().parentElement!.textContent).toContain(
        "membership fee schedule"
      );
      await completeSigningInputs(kind);
      await click(signingLabel(kind));
      expect(signingMutation(kind)).toHaveBeenCalledTimes(1);
      expect(signingMutation(kind).mock.calls[0][0].feeScheduleVersion).toBe(
        CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION
      );
      expect(signingMutation(kind).mock.calls[0][0]).not.toHaveProperty(
        "feeSchedule"
      );
    }
  );
  it.each(["join", "invite", "crm"])(
    "%s displays the actual server snapshot rather than a current client default",
    async kind => {
      const schedule = getCurrentAgreementFeeSchedule();
      const serverSchedule = {
        ...schedule,
        prices: [
          { ...schedule.prices[0], joiningFeePence: 70123 },
          schedule.prices[1],
          schedule.prices[2],
        ],
      };
      mock.template = { ...documentOne, feeSchedule: serverSchedule };
      mock.contract = { ...mock.contract, feeSchedule: serverSchedule };
      await render(signingPage(kind));
      expect(container.querySelector("tbody td")!.textContent).toBe("£701.23");
      await completeSigningInputs(kind);
      await click(signingLabel(kind));
      expect(signingMutation(kind).mock.calls[0][0].feeScheduleVersion).toBe(
        serverSchedule.version
      );
    }
  );
  it.each(
    ["terms", "join", "invite", "crm"].flatMap(kind =>
      ["missing", "invalid", "stale"].map(state => [kind, state])
    )
  )(
    "%s cannot sign with %s fee data despite an available exact PDF",
    async (kind, state) => {
      const feeSchedule =
        state === "missing"
          ? undefined
          : state === "invalid"
            ? { ...getCurrentAgreementFeeSchedule(), vatIncluded: false }
            : {
                ...getCurrentAgreementFeeSchedule(),
                version: "older-fee-schedule",
              };
      mock.template = { ...documentOne, feeSchedule };
      mock.contract = { ...mock.contract, feeSchedule };
      mock.status.mockResolvedValue({
        hasActiveTerm: true,
        hasSigned: false,
        activeVersion: {
          id: 18,
          versionLabel: "December agreement",
          documentSha256: hash,
          documentUrl: "/api/agreement-versions/terms/18/original",
          feeSchedule,
        },
      });
      await render(signingPage(kind));
      if (kind === "terms") await click("Review & Sign");
      expect(container.querySelector("iframe")).not.toBeNull();
      expect(container.textContent).toContain(
        state === "stale"
          ? "no longer current. Signing is disabled"
          : "unavailable. Signing is disabled"
      );
      await completeSigningInputs(kind);
      expect(checkbox().disabled).toBe(true);
      expect(button(signingLabel(kind)).disabled).toBe(true);
      await click(signingLabel(kind));
      expect(signingMutation(kind)).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    }
  );
  it.each(["join", "invite", "crm"])(
    "%s resets consent authority and drawing when only the server fee snapshot changes",
    async kind => {
      await render(signingPage(kind));
      await completeSigningInputs(kind);
      expect(button(signingLabel(kind)).disabled).toBe(false);
      const schedule = getCurrentAgreementFeeSchedule();
      const changed = {
        ...schedule,
        prices: [
          { ...schedule.prices[0], joiningFeePence: 70123 },
          schedule.prices[1],
          schedule.prices[2],
        ],
      };
      mock.template = { ...mock.template, feeSchedule: changed };
      mock.contract = { ...mock.contract, feeSchedule: changed };
      await render(signingPage(kind));
      expect(container.querySelector("tbody td")!.textContent).toBe("£701.23");
      expect(checkbox().getAttribute("data-state")).toBe("unchecked");
      expect(
        container.querySelector<HTMLInputElement>(
          "#business-identity-authority-confirmed"
        )!.checked
      ).toBe(false);
      expect(button(signingLabel(kind)).disabled).toBe(true);
      expect(signingMutation(kind)).not.toHaveBeenCalled();
    }
  );
  it.each(["terms", "join", "invite", "crm"])(
    "%s reports a stale-fee conflict without automatically retrying or advancing",
    async kind => {
      signingMutation(kind).mockRejectedValue(
        new Error(
          "Membership fees have changed. Reload and review before signing again."
        )
      );
      await render(signingPage(kind));
      if (kind === "terms") await click("Review & Sign");
      await completeSigningInputs(kind);
      await click(signingLabel(kind));
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      expect(signingMutation(kind)).toHaveBeenCalledTimes(1);
      expect(mock.error).toHaveBeenCalledWith(
        "Membership fees have changed. Reload and review before signing again."
      );
      expect(mock.success).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    }
  );
});

// These mount the actual default JoinFlow and its real auth, actor, PDF and
// routing hooks. Only external tRPC responses and the canvas/provider boundary
// are synthetic; no normal app bootstrap, live service or browser is involved.
const sessionKey = "jlt_join_session_token";
const unsignedJoin = () => ({
  email: "synthetic@example.test",
  membershipTier: "business_class",
  membershipType: "solo",
  feeSchedule: getCurrentAgreementFeeSchedule(),
  joiningFeePence: 69700,
  monthlyPence: 8700,
  discountCode: null,
  discountedFeePence: null,
  step: "contract",
  contractSignedAt: null,
  billingRequestFlowUrl: null,
  joiningFeePaidAt: null,
  userId: null,
});
const signedJoin = () => ({
  ...unsignedJoin(),
  step: "payment",
  contractSignedAt: "2026-12-22T10:00:00Z",
  billingRequestFlowUrl: "https://provider.example.test/existing-flow",
});
const heading = () => container.querySelector("h1")?.textContent;
async function back() {
  await act(async () => {
    const arrow = container.querySelector("button svg.lucide-arrow-left");
    expect(arrow, "existing back control").not.toBeNull();
    (arrow!.closest("button") as HTMLButtonElement).click();
  });
}
async function chooseJoinPlan() {
  await input("#email", "synthetic@example.test");
  await click("Continue to Contract");
}
function assertNoPaymentMutation() {
  expect(mock.payJoin).not.toHaveBeenCalled();
  expect(mock.applyCode).not.toHaveBeenCalled();
}
function assertSignedReview() {
  expect(heading()).toBe("Contract already signed");
  expect(
    container.querySelector(
      "canvas, #signerName, #signerAddress, [role=checkbox]"
    )
  ).toBeNull();
  expect(button("Continue to Payment")).toBeDefined();
}

describe("mounted top-level JoinFlow resume and back navigation", () => {
  beforeEach(() => {
    mock.topLevel = true;
    mock.user = null; // Genuine anonymous join-token authority, real useAuth.
  });

  it("honors an already-signed startSession payment resume with the same cached token", async () => {
    const cachedUnsigned = unsignedJoin();
    mock.sessions[mock.token] = cachedUnsigned;
    localStorage.setItem(sessionKey, mock.token);
    mock.startJoin.mockResolvedValue({
      sessionToken: mock.token,
      step: "payment",
      isResumed: true,
    });
    await render(h(JoinFlow));
    expect(heading()).toBe("Sign Your Contract");
    await back();
    expect(heading()).toBe("Join JLT Group");
    await chooseJoinPlan();
    expect(mock.startJoin).toHaveBeenCalledWith({
      email: "synthetic@example.test",
      membershipTier: "business_class",
      membershipType: "solo",
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    expect(heading()).toBe("Payment");
    expect(localStorage.getItem(sessionKey)).toBe(mock.token);
    expect(mock.sessions[mock.token]).toBe(cachedUnsigned);
    expect(mock.sessionQueries.mock.calls.at(-1)?.[0]).toEqual({
      sessionToken: mock.token,
    });
    expect(mock.signJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
    await back();
    assertSignedReview();
    await click("Continue to Payment");
    expect(heading()).toBe("Payment");
    assertNoPaymentMutation();
  });

  it("recovers a saved signed session, keeps its provider continuation and never requires a new signature on Back", async () => {
    const saved = signedJoin();
    mock.sessions[mock.token] = saved;
    localStorage.setItem(sessionKey, mock.token);
    await render(h(JoinFlow));
    expect(heading()).toBe("Payment");
    assertNoPaymentMutation();
    await back();
    assertSignedReview();
    await click("Continue to Payment");
    expect(heading()).toBe("Payment");
    expect(mock.sessions[mock.token]).toBe(saved);
    expect(saved.billingRequestFlowUrl).toBe(
      "https://provider.example.test/existing-flow"
    );
    expect(localStorage.getItem(sessionKey)).toBe(mock.token);
    expect(mock.signJoin).not.toHaveBeenCalled();
    expect(mock.startJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
    // Existing handoff remains an explicit button action using the original
    // token. The server, not the UI, verifies manual receipts and reuses the URL.
    await click("Pay £697 & Set Up Direct Debit");
    expect(mock.payJoin).toHaveBeenCalledTimes(1);
    expect(mock.payJoin).toHaveBeenCalledWith({
      sessionToken: mock.token,
      origin: window.location.origin,
    });
    expect(mock.error).toHaveBeenCalledWith("Synthetic provider blocked");
    expect(mock.signJoin).not.toHaveBeenCalled();
  });

  it("reproduces sign → Payment → Back → Contract → Back → Plan → same-token payment resume without re-signing", async () => {
    // Keep the same unsigned getSession object cached throughout: top-level
    // local state must remember success without relying on a refetch or re-sign.
    const cached = unsignedJoin();
    mock.sessions[mock.token] = cached;
    localStorage.setItem(sessionKey, mock.token);
    await render(h(JoinFlow));
    await input("#signerName", "Synthetic Agent");
    await input("#signerAddress", "123 Synthetic Street");
    await draw();
    await consent();
    await click("Sign & Continue to Payment");
    expect(heading()).toBe("Payment");
    expect(mock.signJoin).toHaveBeenCalledTimes(1);
    await back();
    assertSignedReview();
    await click("Back to Plan");
    expect(heading()).toBe("Join JLT Group");
    mock.startJoin.mockResolvedValue({
      sessionToken: mock.token,
      step: "payment",
      isResumed: true,
    });
    await chooseJoinPlan();
    expect(heading()).toBe("Payment");
    expect(localStorage.getItem(sessionKey)).toBe(mock.token);
    expect(mock.sessions[mock.token]).toBe(cached);
    await back();
    assertSignedReview();
    await click("Continue to Payment");
    expect(heading()).toBe("Payment");
    expect(mock.signJoin).toHaveBeenCalledTimes(1);
    assertNoPaymentMutation();
  });

  it("preserves fresh unsigned plan → exact contract → explicit signature → manual payment flow", async () => {
    await render(h(JoinFlow));
    expect(heading()).toBe("Join JLT Group");
    await chooseJoinPlan();
    expect(heading()).toBe("Sign Your Contract");
    expect(localStorage.getItem(sessionKey)).toBe(mock.token);
    expect(container.querySelector("iframe")!.src).toContain("blob:synthetic");
    expect(button("Sign & Continue to Payment").disabled).toBe(true);
    await input("#signerName", "Synthetic Agent");
    await input("#signerAddress", "123 Synthetic Street");
    await draw();
    expect(button("Sign & Continue to Payment").disabled).toBe(true);
    await consent();
    await click("Sign & Continue to Payment");
    expect(mock.signJoin).toHaveBeenCalledTimes(1);
    expect(mock.signJoin).toHaveBeenCalledWith({
      sessionToken: mock.token,
      signatureDataUrl: "data:image/png;base64,c2lnbmF0dXJl",
      signerName: "Synthetic Agent",
      signerAddress: "123 Synthetic Street",
      signingUserAgent: navigator.userAgent,
      consentConfirmed: true,
      templateId: documentOne.templateId,
      documentSha256: hash,
      businessIdentity,
      feeScheduleVersion: CURRENT_AGREEMENT_FEE_SCHEDULE_VERSION,
    });
    expect(heading()).toBe("Payment");
    assertNoPaymentMutation();
    await back();
    assertSignedReview();
    await click("Continue to Payment");
    expect(heading()).toBe("Payment");
    expect(mock.signJoin).toHaveBeenCalledTimes(1);
    assertNoPaymentMutation();
  });

  it("still opens the editable contract for an unsigned abandoned-session resume", async () => {
    mock.startJoin.mockResolvedValue({
      sessionToken: mock.token,
      step: "contract",
      isResumed: true,
    });
    await render(h(JoinFlow));
    await chooseJoinPlan();
    expect(heading()).toBe("Sign Your Contract");
    expect(container.querySelector("canvas")).not.toBeNull();
    expect(button("Sign & Continue to Payment").disabled).toBe(true);
    expect(button("Continue to Payment")).toBeUndefined();
    await back();
    expect(heading()).toBe("Join JLT Group");
    expect(mock.signJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
  });

  it("retains manual-receipt rejection and the saved token without bypassing it with automatic payment", async () => {
    mock.sessions[mock.token] = signedJoin();
    localStorage.setItem(sessionKey, mock.token);
    await render(h(JoinFlow));
    await back();
    assertSignedReview();
    await click("Back to Plan");
    mock.startJoin.mockRejectedValue(
      new Error(
        "Your joining fee has already been recorded. Please sign in or contact JLT; do not pay again."
      )
    );
    await chooseJoinPlan();
    expect(heading()).toBe("Join JLT Group");
    expect(mock.error).toHaveBeenCalledWith(
      "Your joining fee has already been recorded. Please sign in or contact JLT; do not pay again."
    );
    expect(localStorage.getItem(sessionKey)).toBe(mock.token);
    expect(mock.signJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
  });

  it("keeps a fresh contract read-only under support impersonation using actual security hooks", async () => {
    mock.user = { ...human(), supportImpersonation: { actorId: 7 } };
    await render(h(JoinFlow));
    await chooseJoinPlan();
    expect(heading()).toBe("Sign Your Contract");
    expect(container.textContent).toContain("Signing is read-only");
    expect(button("Sign & Continue to Payment").disabled).toBe(true);
    expect(mock.signJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
  });

  it("clears an expired saved session and returns to Plan without payment or signature mutation", async () => {
    localStorage.setItem(sessionKey, mock.token);
    mock.sessionError = new Error("Session has expired. Please start again.");
    await render(h(JoinFlow));
    expect(heading()).toBe("Join JLT Group");
    expect(localStorage.getItem(sessionKey)).toBeNull();
    expect(mock.signJoin).not.toHaveBeenCalled();
    assertNoPaymentMutation();
  });
});
