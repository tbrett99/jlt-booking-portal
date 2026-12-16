// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  data: {} as Record<string, any>,
  calls: {} as Record<string, ReturnType<typeof vi.fn>>,
  reads: vi.fn(),
  network: vi.fn(() => { throw new Error("Network is forbidden in account composition tests"); }),
  user: { id: 17, name: "Example Agent", email: "agent@example.test" } as any,
}));
vi.mock("@/_core/hooks/useAuth", () => ({ useAuth: () => ({ user: transport.user, loading: false }) }));
vi.mock("@/lib/trpc", () => {
  function branch(parts: string[] = []): any {
    return new Proxy({}, { get(_target, property: string) {
      const key = parts.join(".");
      if (property === "useUtils" || property === "client") return property === "useUtils" ? () => branch() : branch();
      if (property === "invalidate") return vi.fn();
      if (property === "query") return async () => {
        transport.reads(key);
        return transport.data[key];
      };
      if (["mutate", "mutateAsync"].includes(property)) {
        transport.calls[key] ??= vi.fn();
        return transport.calls[key];
      }
      if (property === "useMutation") return () => {
        transport.calls[key] ??= vi.fn();
        return { mutate: transport.calls[key], mutateAsync: transport.calls[key], isPending: false };
      };
      if (property === "useQuery") return (input?: any, options?: any) => {
        transport.reads(key, input, options);
        return { data: transport.data[key], isLoading: false, isFetching: false, isError: false, error: null, refetch: vi.fn() };
      };
      return branch([...parts, property]);
    } });
  }
  return { trpc: branch() };
});

import MyProfile from "./MyProfile";
import LoginPage from "./LoginPage";
import RegisterPage from "./RegisterPage";
import ResetPasswordPage from "./ResetPasswordPage";
import JoinFlow from "./JoinFlow";
import SecurityPage from "./SecurityPage";
import InfoFunnelPage from "./InfoFunnelPage";
import AgentApplicationForm from "./crm/AgentApplicationForm";
import MembershipSelection from "./crm/MembershipSelection";
import OnboardingDashboard from "./agent/OnboardingDashboard";
import TermsAndPolicies from "./TermsAndPolicies";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  transport.data = {};
  transport.calls = {};
  transport.user = { id: 17, name: "Example Agent", email: "agent@example.test" };
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", transport.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { transport.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { transport.network(); } });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(transport.network).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(component: React.ReactNode) { await act(async () => root.render(component)); }
async function click(text: string, scope: ParentNode = container) {
  const target = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === text);
  expect(target, text).toBeTruthy();
  await act(async () => target!.click());
}
async function input(id: string, value: string, scope: ParentNode = document.body) {
  const node = scope.querySelector<HTMLInputElement>(`#${id}`)!;
  expect(node, id).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function precedes(first: Element, second: Element) {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("Account real layout composition", () => {
  it("groups account details before profile context and keeps canonical recognition at identity", async () => {
    transport.data["crm.agentCrm.getMyProfile"] = { profile: { bankAccountName: "Example Agent", bankSortCode: "123456", bankAccountNumber: "12345678" }, tags: ["trailblazer"], suppliers: ["Example supplier"] };
    transport.data["crm.agentCrm.getMyChangeRequests"] = [{ id: 2, fieldLabel: "Mobile", requestedValue: "07700000000", status: "pending", createdAt: "2026-12-01" }];
    await mount(<MyProfile />);
    const main = container.querySelector('main[aria-label="Account details"]')!;
    const aside = container.querySelector('aside[aria-label="Profile context and change requests"]')!;
    precedes(main, aside);
    expect(main.textContent).toContain("Contact Details");
    expect(main.textContent).toContain("Business Details");
    expect(main.textContent).toContain("For commission and reimbursement payments only");
    expect(main.textContent).toContain("••-••-••");
    expect(main.textContent).toContain("••••••••");
    expect(aside.textContent).toContain("Manage public profile");
    expect(aside.textContent).toContain("Change Requests");
    expect(aside.textContent).toContain("Pending");
    expect(container.querySelectorAll("[data-trailblazer-badge]")).toHaveLength(1);
    expect(transport.calls["crm.agentCrm.submitChangeRequest"]).not.toHaveBeenCalled();
  });

  it("retains the real bank-change warning, editable request and exact mutation payload", async () => {
    transport.data["crm.agentCrm.getMyProfile"] = { profile: {}, tags: [], suppliers: [] };
    transport.data["crm.agentCrm.getMyChangeRequests"] = [];
    await mount(<MyProfile />);
    const bankLabel = Array.from(container.querySelectorAll("p")).find(node => node.textContent === "Account Name")!;
    await click("Request Update", bankLabel.parentElement!.parentElement!);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("commission and reimbursement payments only");
    expect(dialog.textContent).toContain("It will not change the account used for your monthly Direct Debit");
    await input("newValue", "Updated Agent");
    await click("Submit Request", dialog);
    expect(transport.calls["crm.agentCrm.submitChangeRequest"]).toHaveBeenCalledWith({ fieldName: "bankAccountName", fieldLabel: "Bank Account Name", currentValue: undefined, requestedValue: "Updated Agent", reason: undefined });
  });

  it("keeps one live sign-in form and all passkey/password recovery controls in its column", async () => {
    await mount(<LoginPage />);
    const entry = container.querySelector("[data-account-entry]")!;
    const formSection = entry.querySelector('section[aria-label="Portal sign-in"]')!;
    expect(entry.children).toHaveLength(2);
    precedes(entry.children[0], formSection);
    expect(formSection.querySelectorAll("form")).toHaveLength(1);
    expect(formSection.querySelector("#email")).toBeTruthy();
    expect(formSection.querySelector("#password")).toBeTruthy();
    expect(formSection.textContent).toContain("Staff: sign in with a passkey");
    await click("Forgot password?", formSection);
    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("#forgot-email")).toBeTruthy();
    expect(dialog.textContent).toContain("Send reset link");
  });

  it("groups registration identity and credentials without changing validation or fields", async () => {
    await mount(<RegisterPage />);
    const form = container.querySelector("form")!;
    expect(Array.from(form.querySelectorAll("legend")).map(node => node.textContent)).toEqual(["Your identity", "Secure your account"]);
    expect(form.querySelectorAll("input")).toHaveLength(4);
    await input("name", "Example Agent");
    await input("email", "agent@example.test");
    await input("password", "eight-characters");
    await input("confirm-password", "eight-characters");
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(transport.calls["auth.selfRegister"]).toHaveBeenCalledWith({ name: "Example Agent", email: "agent@example.test", password: "eight-characters" });
  });

  it("retains reset-link invalidity gate inside the new entry form column", async () => {
    await mount(<ResetPasswordPage />);
    const section = container.querySelector('section[aria-label="Password reset"]')!;
    expect(section.textContent).toContain("This reset link is invalid or has expired");
    expect(section.querySelector("form")).toBeNull();
    expect(transport.calls["auth.resetPassword"]).not.toHaveBeenCalled();
  });

  it("groups eligible sign-in methods before recovery context without prompting or mutating credentials", async () => {
    transport.data["auth.me"] = { id: 47, role: "admin", isActive: true, portalStatus: "active", mustChangePassword: false, loginMethod: "password" };
    transport.data["mfa.status"] = { configured: true, enabled: false, canEnrol: true, adminEnrolmentAvailable: true, recoveryCodesRemaining: 0, enabledAt: null };
    transport.data["passkeys.status"] = { available: true, canEnrol: true, credentials: [] };
    await mount(<SecurityPage />);
    const methods = container.querySelector('section[aria-label="Sign-in methods"]')!;
    const recovery = container.querySelector('aside[aria-label="Authenticator and account recovery guidance"]')!;
    precedes(methods, recovery);
    expect(methods.textContent).toContain("Authenticator app");
    expect(methods.textContent).toContain("Passkeys");
    expect(methods.querySelectorAll("#passkeys-heading")).toHaveLength(1);
    expect(recovery.textContent?.replace(/\s+/g, " ")).toContain("there is no self-service bypass or automatic MFA reset");
    expect(transport.reads.mock.calls.filter(([key]) => key === "mfa.status")).toHaveLength(1);
    expect(transport.reads.mock.calls.filter(([key]) => key === "passkeys.status")).toHaveLength(1);
    expect(Object.values(transport.calls).every(call => call.mock.calls.length === 0)).toBe(true);
  });

  it("keeps plan selection in the working area with fee, email and continue in the action rail", async () => {
    transport.data["join.getPricing"] = { joiningFeePence: 29700, tiers: [ { tier: "business_class", label: "Business Class", types: [{ type: "solo", monthlyPence: 8700 }] }, { tier: "first_class", label: "First Class", types: [{ type: "solo", monthlyPence: 12700 }] } ] };
    await mount(<JoinFlow />);
    const main = container.querySelector('section[aria-label="Membership selection"]')!;
    const aside = container.querySelector('aside[aria-label="Joining fee and account email"]')!;
    precedes(main, aside);
    expect(main.textContent).toContain("1. Will you be joining solo or as a team?");
    expect(main.textContent).toContain("Business Class");
    expect(main.textContent).toContain("First Class");
    expect(aside.textContent).toContain("£297");
    expect(aside.querySelector("#email")).toBeTruthy();
    expect(aside.textContent).toContain("Continue to Contract");
    expect(transport.calls["join.startSession"]).not.toHaveBeenCalled();
  });

  it("places the prospectus lead form next to opportunity context, not below the FAQ stack", async () => {
    await mount(<InfoFunnelPage />);
    const entry = container.querySelector("[data-account-entry]")!;
    const form = entry.querySelector("#get-info")!;
    const faqHeading = Array.from(container.querySelectorAll("h2")).find(node => node.textContent === "You have questions")!;
    precedes(form, faqHeading);
    expect(form.querySelectorAll('input:not([type="checkbox"])')).toHaveLength(4);
    expect(form.querySelector('button[type="submit"]')!.hasAttribute("disabled")).toBe(true);
    expect(form.textContent).toContain("You can unsubscribe at any time");
  });

  it("keeps membership payment date and conditional selection in one rail", async () => {
    await mount(<MembershipSelection />);
    const working = container.querySelector('section[aria-label="Membership tiers"]')!;
    const rail = container.querySelector('aside[aria-label="Payment date and membership selection"]')!;
    precedes(working, rail);
    expect(rail.textContent).not.toContain("Your Selection");
    const tierHeading = Array.from(working.querySelectorAll("h2")).find(node => node.textContent === "Business Class")!;
    await act(async () => tierHeading.parentElement!.click());
    const day = Array.from(rail.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.includes("15th"))!;
    await act(async () => day.click());
    expect(rail.textContent).toContain("Your Selection");
    expect(rail.textContent).toContain("£87/month");
    expect(rail.textContent).toContain("Set Up Direct Debit");
    expect(transport.reads).toHaveBeenCalledWith("crm.paymentConfig.getDirectDebitUrl", { tier: "business_class", paymentDay: "15" }, { enabled: false });
  });

  it("keeps the current readiness step context separate from real questions and declaration", async () => {
    await mount(<AgentApplicationForm />);
    const aside = container.querySelector('aside[aria-label="Application step context"]')!;
    const questions = container.querySelector('section[aria-label="Application questions and declaration"]')!;
    precedes(aside, questions);
    expect(aside.textContent).toContain("Background & Experience");
    await click("Next", questions);
    expect(aside.textContent).toContain("Travel Business Plans");
    await click("Next", questions); await click("Next", questions); await click("Next", questions);
    const submit = Array.from(questions.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent === "Submit Application")!;
    expect(submit.disabled).toBe(true);
    expect(questions.textContent).toContain("I confirm the above declaration");
    expect(transport.calls["crm.arForm.submit"]).not.toHaveBeenCalled();
  });

  it("retains onboarding section sequence and a single expanded real form beside access context", async () => {
    transport.data["crm.agentCrm.getMyProfile"] = { profile: {} };
    transport.data["join.getMyTeamInviteStatus"] = { isTeam: false };
    await mount(<OnboardingDashboard />);
    const main = container.querySelector('main[aria-label="Onboarding account sections"]')!;
    const rail = container.querySelector('aside[aria-label="Onboarding access and team context"]')!;
    precedes(main, rail);
    expect(main.textContent).toContain("Personal Details");
    expect(main.textContent).toContain("Bank Details for Commission");
    expect(main.textContent).toContain("JLT Email Address");
    expect(rail.textContent).toContain("Training portal access coming soon");
    expect(container.textContent).toContain("0/6 complete");
    const header = Array.from(main.querySelectorAll("span")).find(node => node.textContent === "Bank Details for Commission")!;
    await act(async () => header.click());
    expect(main.querySelector('input[placeholder="12-34-56"]')).toBeTruthy();
    expect(main.querySelector('input[placeholder="As it appears on your ID"]')).toBeNull();
    expect(transport.calls["crm.agentCrm.saveOnboardingProfile"]).not.toHaveBeenCalled();
  });

  it("keeps policy navigation beside the reader and preserves active-tab switching", async () => {
    await mount(<TermsAndPolicies />);
    const navigation = container.querySelector('[aria-label="Policy documents"]')!;
    const content = container.querySelector('[role="tabpanel"]')!;
    precedes(navigation, content);
    expect(container.textContent).toContain("Reading this page does not record acceptance");
    const tab = Array.from(navigation.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent === "Privacy Policy")!;
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      tab.click();
    });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[role="tabpanel"][data-state="active"]')!.textContent).toContain("Who We Are");
  });
});
