// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Transport/authentication boundaries only. CRM, Wouter, Radix Sheet, Security
// controls and the existing MfaSupportPanel are actually mounted.
const mock = vi.hoisted(() => ({
  user: null as any,
  loading: false,
  authError: null as Error | null,
  agents: [] as any[],
  detail: undefined as any,
  status: vi.fn(),
  password: vi.fn(),
  impersonate: vi.fn(),
  reset: vi.fn(),
  mutations: [] as string[],
  network: vi.fn(),
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: mock.user,
    loading: mock.loading,
    error: mock.authError,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/trpc", () => {
  const proxy = (parts: string[] = []): any =>
    new Proxy(() => undefined, {
      get: (_target, property: string) => {
        const path = parts.join(".");
        if (property === "useQuery")
          return () => {
            const data =
              path === "crm.agentCrm.list"
                ? mock.agents
                : path === "crm.agentCrm.get"
                  ? mock.detail
                  : [
                        "crm.agentCrm.listTeams",
                        "gocardless.adminGetCurrentPaymentIssues",
                        "crm.agentNotes.list",
                      ].includes(path)
                    ? []
                    : undefined;
            return {
              data,
              isLoading: false,
              isFetching: false,
              isError: false,
              error: null,
              refetch: vi.fn(),
            };
          };
        if (property === "useMutation")
          return () => ({
            isPending: false,
            mutate: () => mock.mutations.push(path),
            mutateAsync: () => {
              throw new Error(`Unexpected hook mutation ${path}`);
            },
          });
        if (property === "useUtils") return () => proxy(["utils"]);
        if (property === "query" && path === "utils.client.mfaSupport.status")
          return mock.status;
        if (
          property === "mutate" &&
          path === "utils.client.mfaSupport.sendPasswordReset"
        )
          return mock.password;
        if (property === "mutate" && path === "utils.client.users.impersonate")
          return mock.impersonate;
        if (property === "mutate" && path === "utils.client.mfaSupport.reset")
          return mock.reset;
        if (["query", "mutate", "mutateAsync"].includes(property))
          throw new Error(`Unexpected transport ${path}`);
        if (property === "invalidate") return vi.fn();
        return proxy([...parts, property]);
      },
    });
  return { trpc: proxy() };
});

import AgentSecurityTab, {
  type AgentSecurityTarget,
} from "../client/src/components/mfa-support/AgentSecurityTab";
import AgentCrm, {
  AgentCrmSheet,
  resolveCrmAgentRecordSection,
} from "../client/src/pages/crm/AgentCrm";
import { PortalSessionContext } from "../client/src/contexts/PortalSessionContext";
import type { MfaSupportActor } from "../client/src/components/mfa-support/MfaSupportPanel";

const admin: MfaSupportActor = {
  id: 901,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  readOnly: false,
};
const target: AgentSecurityTarget = {
  id: 72,
  name: "Synthetic Agent",
  email: "crm@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
};
const agent = {
  ...target,
  phone: null,
  createdAt: new Date("2026-01-01"),
  tags: [],
  crmProfile: null,
  portalStatus: "active" as const,
};
const status = (overrides: Record<string, unknown> = {}) => ({
  target: {
    id: 72,
    name: "Synthetic Agent",
    email: "saved@example.test",
    role: "agent",
  },
  enabled: true,
  recoveryRequired: false,
  canReset: true,
  version: 9,
  history: [],
  ...overrides,
});
let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.network.mockImplementation(() => {
    throw new Error("Network forbidden");
  });
  vi.stubGlobal("fetch", mock.network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        mock.network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        mock.network();
      }
    }
  );
  (window as any).happyDOM.setURL("https://portal.example.test/crm/agents");
  window.history.replaceState(null, "", "/crm/agents");
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  window.localStorage.clear();
  window.sessionStorage.clear();
  mock.user = { ...admin };
  mock.loading = false;
  mock.authError = null;
  mock.agents = [agent, { ...agent, id: 73, name: "Second Agent" }];
  mock.detail = { tags: [], supplierLogins: [] };
  mock.mutations = [];
  mock.status.mockImplementation(async ({ targetId }) =>
    status({ target: { ...status().target, id: targetId } })
  );
  mock.password.mockResolvedValue({
    success: true,
    notificationStatus: "accepted",
  });
  mock.impersonate.mockResolvedValue({
    success: true,
    targetName: "Synthetic Agent",
  });
  mock.reset.mockResolvedValue({
    success: true,
    version: 10,
    recoveryRequired: true,
    notificationStatus: "accepted",
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  expect(mock.network).not.toHaveBeenCalled();
  expect(mock.mutations).toEqual([]);
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  expect(document.body.innerHTML).not.toContain("PRIVATE-STAFF-PASSWORD");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(element: React.ReactElement, locked = false) {
  await act(async () =>
    root.render(
      React.createElement(
        PortalSessionContext.Provider,
        { value: { locked, retainedUser: null } },
        element
      )
    )
  );
}
const panel = (
  props: Partial<React.ComponentProps<typeof AgentSecurityTab>> = {}
) =>
  React.createElement(AgentSecurityTab, {
    actor: mock.user,
    target,
    onClose,
    ...props,
  });
const sheet = (
  props: Partial<React.ComponentProps<typeof AgentCrmSheet>> = {}
) =>
  React.createElement(AgentCrmSheet, {
    agent,
    open: true,
    onClose,
    onRefresh: vi.fn(),
    ...props,
  });
function button(text: string, scope: ParentNode = document) {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    node => node.textContent?.trim() === text
  );
}
async function click(text: string) {
  expect(button(text), `${text}: ${document.body.textContent}`).toBeTruthy();
  await act(async () => button(text)!.click());
}
async function chooseSection(name: string) {
  const node = Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Agent record sections"] button'
    )
  ).find(button => button.querySelector("span span")?.textContent === name);
  expect(node, name).toBeTruthy();
  await act(async () => node!.click());
}
async function confirm(kind: "password" | "view") {
  await click(
    kind === "password" ? "Send password reset email" : "View as agent"
  );
  const form = document.querySelector<HTMLFormElement>(
    `form[aria-label="${kind === "password" ? "Confirm password reset email" : "Confirm view as agent"}"]`
  )!;
  expect(form).toBeTruthy();
  await act(async () =>
    form.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  );
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
async function input(id: string, value: string) {
  const node = document.getElementById(id) as
    | HTMLInputElement
    | HTMLTextAreaElement;
  expect(node).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      node.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype,
      "value"
    )!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function deferred<T = any>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("actual CRM Security navigation", () => {
  it("makes no security requests for unselected list rows or the open Overview", async () => {
    await render(React.createElement(AgentCrm));
    expect(mock.status).not.toHaveBeenCalled();
    await click("View");
    expect(
      document.querySelector('[data-slot="sheet-content"][data-state="open"]')
    ).toBeTruthy();
    expect(mock.status).not.toHaveBeenCalled();
    expect(mock.password).not.toHaveBeenCalled();
    expect(mock.impersonate).not.toHaveBeenCalled();
    await chooseSection("Security");
    expect(mock.status).toHaveBeenCalledTimes(2);
    expect(
      mock.status.mock.calls.every(([input]) => input.targetId === 72)
    ).toBe(true);
    expect(document.body.textContent).toContain("Password reset");
    expect(document.body.textContent).toContain("Authenticator/2FA");
    expect(button("Reset authenticator")).toBeTruthy();
    await chooseSection("Overview");
    expect(button("Send password reset email")).toBeUndefined();
  });
  it("opens the Security deep link through the actual Wouter search", async () => {
    expect(resolveCrmAgentRecordSection("security")).toBe("security");
    await act(async () =>
      window.history.pushState(null, "", "/crm/agents?agent=73&tab=security")
    );
    await render(React.createElement(AgentCrm));
    expect(mock.status).toHaveBeenCalledTimes(2);
    expect(
      mock.status.mock.calls.every(([input]) => input.targetId === 73)
    ).toBe(true);
    await click("Close Security");
    expect(button("Send password reset email")).toBeUndefined();
  });
  it.each([
    "loading",
    "error",
    "readOnly",
    "bot",
    "self",
    "locked",
    "impersonated",
  ])("blocks %s staff recognition even with a retained user", async kind => {
    if (kind === "loading") mock.loading = true;
    if (kind === "error")
      mock.authError = new Error("Synthetic recognition error");
    if (kind === "readOnly") mock.user.readOnly = true;
    if (kind === "bot") mock.user.role = "bot";
    if (kind === "self") mock.user.id = 72;
    if (kind === "impersonated") document.cookie = "is_impersonating=1; path=/";
    await render(sheet({ initialSection: "security" }), kind === "locked");
    expect(mock.status).not.toHaveBeenCalled();
    expect(button("Send password reset email")).toBeUndefined();
  });
  it("does not mount Security while its sheet is closed", async () => {
    await render(sheet({ open: false, initialSection: "security" }));
    expect(mock.status).not.toHaveBeenCalled();
  });
  it("closes and reopens the list profile without reviving Security or making security reads", async () => {
    await render(React.createElement(AgentCrm));
    await click("View");
    await chooseSection("Security");
    expect(mock.status).toHaveBeenCalledTimes(2);
    await click("Back to agents");
    await click("View");
    expect(mock.status).toHaveBeenCalledTimes(2);
    expect(button("Send password reset email")).toBeUndefined();
  });
});

describe("selected Security eligibility and MFA panel reuse", () => {
  it("gives normal admins reset controls and a Super Admin-only caption, never a view button", async () => {
    await render(panel());
    expect(button("Send password reset email")).toBeTruthy();
    expect(button("Reset authenticator")).toBeTruthy();
    expect(button("View as agent")).toBeUndefined();
    expect(host.textContent).toContain("Super Admin-only");
    expect(host.textContent).toContain(
      "does not disable 2FA or allow security setting changes"
    );
    expect(mock.password).not.toHaveBeenCalled();
    expect(mock.reset).not.toHaveBeenCalled();
    expect(mock.impersonate).not.toHaveBeenCalled();
  });
  it.each([
    { isActive: false },
    { isActive: undefined },
    { portalStatus: "paused" },
    { portalStatus: "cancelled" },
    { role: "admin" },
  ])("does not invent target eligibility %j", async fields => {
    await render(panel({ target: { ...target, ...fields } }));
    expect(mock.status).not.toHaveBeenCalled();
  });
  it.each([
    { isActive: false },
    { portalStatus: "paused" },
    { mustChangePassword: true },
    { role: "agent" },
    { readOnly: true },
  ])("blocks ineligible actor %j", async fields => {
    await render(panel({ actor: { ...admin, ...fields } }));
    expect(mock.status).not.toHaveBeenCalled();
  });
  it.each(["failure", "wrong-target", "malformed"])(
    "blocks unverified %s security status",
    async kind => {
      mock.user.role = "super_admin";
      if (kind === "failure")
        mock.status.mockRejectedValue(new Error("PRIVATE-SERVER-ERROR"));
      if (kind === "wrong-target")
        mock.status.mockResolvedValue(
          status({ target: { ...status().target, id: 99 } })
        );
      if (kind === "malformed")
        mock.status.mockResolvedValue({ enabled: true });
      await render(panel());
      expect(button("Send password reset email")!.disabled).toBe(false);
      expect(button("View as agent")!.disabled).toBe(true);
      expect(button("Reset authenticator")).toBeUndefined();
      expect(host.textContent).toContain("could not be verified");
      expect(host.textContent).not.toContain("PRIVATE-SERVER-ERROR");
      await confirm("password");
      expect(mock.password).toHaveBeenCalledWith({ targetId: 72 });
    }
  );
  it("uses the unchanged actual MFA reset form and renders fresh recovery state", async () => {
    await render(panel());
    await click("Reset authenticator");
    await input(
      "mfa-support-reason",
      "Identity verified through approved support checks"
    );
    await input("mfa-support-password", "PRIVATE-STAFF-PASSWORD");
    await input("mfa-support-code", "123456");
    await act(async () => {
      (
        document.getElementById("mfa-support-identity") as HTMLInputElement
      ).click();
    });
    await act(async () => {
      (
        document.getElementById("mfa-support-confirm") as HTMLInputElement
      ).click();
    });
    mock.status.mockResolvedValue(
      status({ recoveryRequired: true, canReset: false, version: 10 })
    );
    await click("Confirm authenticator reset");
    expect(mock.reset).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: 72,
        password: "PRIVATE-STAFF-PASSWORD",
        code: "123456",
        expectedVersion: 9,
      })
    );
    expect(host.textContent).toContain("Authenticator reset committed");
    expect(host.textContent).toContain("Authenticator recovery required");
    await click("Refresh security checks");
    expect(host.textContent).toContain("Authenticator recovery required");
  });
});

describe("password reset email intent and outcomes", () => {
  it("requires a clicked confirmation and checked target before sending only targetId", async () => {
    await render(panel());
    await click("Send password reset email");
    expect(mock.password).not.toHaveBeenCalled();
    expect(button("Confirm send reset email")!.disabled).toBe(true);
    const form = document.querySelector(
      'form[aria-label="Confirm password reset email"]'
    )!;
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      )
    );
    expect(mock.password).not.toHaveBeenCalled();
    expect(form.textContent).toContain("saved@example.test");
    expect(form.textContent).not.toContain("crm@example.test");
    await click("Cancel");
    expect(mock.password).not.toHaveBeenCalled();
    await confirm("password");
    expect(mock.password).toHaveBeenCalledOnce();
    expect(mock.password).toHaveBeenCalledWith({ targetId: 72 });
    expect(host.textContent).toContain("accepted for sending");
    expect(host.textContent).toContain("not confirmation of delivery");
    expect(host.textContent).toContain("No password was set or returned");
  });
  it("reports failed acceptance truthfully, without retry or password changes", async () => {
    mock.password.mockResolvedValue({
      success: true,
      notificationStatus: "failed",
    });
    await render(panel());
    await confirm("password");
    expect(host.textContent).toContain("could not be accepted");
    expect(host.textContent).toContain("Check the agent’s email");
    expect(mock.password).toHaveBeenCalledOnce();
  });
  it.each(["network", "malformed"])(
    "treats %s result as unknown and allows only another explicit confirmation",
    async kind => {
      if (kind === "network")
        mock.password.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
      else
        mock.password.mockResolvedValueOnce({
          success: false,
          password: "PRIVATE-SERVER-ERROR",
        });
      await render(panel());
      await confirm("password");
      expect(host.textContent).toContain("outcome is unknown");
      expect(host.textContent).toContain(
        "Check the agent’s email before an explicit retry"
      );
      expect(host.textContent).not.toContain("PRIVATE-SERVER-ERROR");
      expect(mock.password).toHaveBeenCalledOnce();
      await render(panel());
      expect(mock.password).toHaveBeenCalledOnce();
      await confirm("password");
      expect(mock.password).toHaveBeenCalledTimes(2);
    }
  );
  it("allows the explicit password link while MFA status is still unavailable", async () => {
    const pending = deferred();
    mock.status.mockReturnValue(pending.promise);
    await render(panel());
    expect(host.textContent).toContain("Checking selected agent security");
    await confirm("password");
    expect(mock.password).toHaveBeenCalledWith({ targetId: 72 });
    await act(async () =>
      pending.reject(new Error("Password change required"))
    );
    expect(host.textContent).toContain("accepted for sending");
    expect(button("Reset authenticator")).toBeUndefined();
  });
  it("allows password links during required authenticator recovery without resetting MFA", async () => {
    mock.status.mockResolvedValue(
      status({ recoveryRequired: true, canReset: false })
    );
    await render(panel());
    await confirm("password");
    expect(mock.password).toHaveBeenCalledOnce();
    expect(mock.reset).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Authenticator recovery required");
  });
  it("does not offer an email request when the genuine target has no saved email", async () => {
    mock.status.mockResolvedValue(
      status({ target: { ...status().target, email: null } })
    );
    await render(panel({ target: { ...target, email: null } }));
    expect(button("Send password reset email")!.disabled).toBe(true);
    expect(mock.password).not.toHaveBeenCalled();
  });
  it("destroys confirmation on target change rather than sending to the new selection", async () => {
    await render(panel());
    await click("Send password reset email");
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('form input[type="checkbox"]')!
        .click()
    );
    await render(panel({ target: { ...target, id: 73 } }));
    expect(
      document.querySelector('form[aria-label="Confirm password reset email"]')
    ).toBeNull();
    expect(mock.password).not.toHaveBeenCalled();
  });
  it("prevents duplicate submission synchronously while pending", async () => {
    const pending = deferred();
    mock.password.mockReturnValue(pending.promise);
    await render(panel());
    await click("Send password reset email");
    const form = document.querySelector("form")!;
    await act(async () =>
      form.querySelector<HTMLInputElement>("input")!.click()
    );
    await act(async () => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mock.password).toHaveBeenCalledOnce();
    expect(button("Requesting reset email…")!.disabled).toBe(true);
    await act(async () =>
      pending.resolve({ success: true, notificationStatus: "accepted" })
    );
  });
  it.each(["target", "actor", "route", "search", "lock", "unmount"])(
    "destroys pending password owner on %s and ignores late results",
    async kind => {
      const pending = deferred();
      mock.password.mockReturnValue(pending.promise);
      await render(panel());
      await confirm("password");
      if (kind === "target")
        await render(panel({ target: { ...target, id: 73 } }));
      if (kind === "actor")
        await render(panel({ actor: { ...admin, id: 902 } }));
      if (kind === "route")
        await act(async () => window.history.pushState(null, "", "/other"));
      if (kind === "search")
        await act(async () =>
          window.history.pushState(null, "", "/crm/agents?tab=other")
        );
      if (kind === "lock") await render(panel(), true);
      if (kind === "unmount") await render(React.createElement("div"));
      await act(async () =>
        pending.resolve({ success: true, notificationStatus: "accepted" })
      );
      expect(host.textContent).not.toContain("was accepted for sending");
      expect(button("Requesting reset email…")).toBeUndefined();
    }
  );
});

describe("intentional active MFA agent impersonation", () => {
  beforeEach(() => {
    mock.user = { ...admin, role: "super_admin" };
  });
  it("permits active MFA-enabled agents, rechecks status after confirmation and intentionally reloads root", async () => {
    await render(panel());
    expect(mock.impersonate).not.toHaveBeenCalled();
    expect(button("View as agent")!.disabled).toBe(false);
    await confirm("view");
    expect(mock.status).toHaveBeenCalledTimes(3);
    expect(mock.impersonate).toHaveBeenCalledOnce();
    expect(mock.impersonate).toHaveBeenCalledWith({ userId: 72 });
    expect(window.location.pathname).toBe("/");
  });
  it("blocks a recovery-pending active agent without disabling or resetting MFA", async () => {
    mock.status.mockResolvedValue(
      status({ recoveryRequired: true, canReset: false })
    );
    await render(panel());
    expect(button("View as agent")!.disabled).toBe(true);
    expect(host.textContent).toContain(
      "Unavailable while authenticator recovery is required"
    );
    expect(mock.impersonate).not.toHaveBeenCalled();
  });
  it("catches newly required recovery at the confirmed fresh read", async () => {
    await render(panel());
    mock.status.mockResolvedValue(
      status({ recoveryRequired: true, canReset: false })
    );
    await confirm("view");
    expect(mock.impersonate).not.toHaveBeenCalled();
    expect(host.textContent).toContain("must complete recovery");
  });
  it("never sends viewing request if the confirmed fresh check fails", async () => {
    await render(panel());
    mock.status.mockRejectedValue(new Error("Synthetic status failure"));
    await confirm("view");
    expect(mock.impersonate).not.toHaveBeenCalled();
    expect(button("View as agent")!.disabled).toBe(true);
  });
  it("unknown impersonation result gives own-login refresh guidance and blocks all subsequent actions", async () => {
    mock.impersonate.mockRejectedValue(new Error("PRIVATE-SERVER-ERROR"));
    await render(panel());
    await confirm("view");
    expect(window.location.pathname).toBe("/crm/agents");
    expect(host.textContent).toContain("verify your own login");
    expect(button("View as agent")!.disabled).toBe(true);
    expect(button("Send password reset email")!.disabled).toBe(true);
    expect(mock.impersonate).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("PRIVATE-SERVER-ERROR");
  });
  it.each(["target", "actor", "lock", "route", "search"])(
    "does not silently reload from a late %s owner response and warns mounted owner",
    async kind => {
      const pending = deferred();
      mock.impersonate.mockReturnValue(pending.promise);
      await render(panel());
      await confirm("view");
      if (kind === "target")
        await render(panel({ target: { ...target, id: 73 } }));
      if (kind === "actor")
        await render(panel({ actor: { ...mock.user, id: 902 } }));
      if (kind === "lock") await render(panel(), true);
      if (kind === "route")
        await act(async () => window.history.pushState(null, "", "/other"));
      if (kind === "search")
        await act(async () =>
          window.history.pushState(null, "", "/crm/agents?tab=other")
        );
      const url = window.location.href;
      await act(async () =>
        pending.resolve({ success: true, targetName: "Synthetic Agent" })
      );
      expect(window.location.href).toBe(url);
      expect(host.textContent).toContain("verify your own login");
      expect(button("View as agent")).toBeUndefined();
      expect(button("Send password reset email")).toBeUndefined();
    }
  );
  it("ignores a late response after the whole tab unmounts instead of changing location", async () => {
    const pending = deferred();
    mock.impersonate.mockReturnValue(pending.promise);
    await render(panel());
    await confirm("view");
    await render(React.createElement("div"));
    await act(async () =>
      pending.resolve({ success: true, targetName: "Synthetic Agent" })
    );
    expect(window.location.pathname).toBe("/crm/agents");
    expect(host.textContent).toBe("");
  });
  it("destroys unchecked/checked confirmation when the actor becomes read-only", async () => {
    await render(panel());
    await click("View as agent");
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('form input[type="checkbox"]')!
        .click()
    );
    await render(panel({ actor: { ...mock.user, readOnly: true } }));
    expect(document.querySelector("form")).toBeNull();
    expect(mock.impersonate).not.toHaveBeenCalled();
  });
  it("never sends an unchecked or cancelled viewing confirmation", async () => {
    await render(panel());
    await click("View as agent");
    const form = document.querySelector(
      'form[aria-label="Confirm view as agent"]'
    )!;
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      )
    );
    await click("Cancel");
    expect(mock.impersonate).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/crm/agents");
  });
  it("warns the mounted owner when a stale viewing request rejects rather than assuming cookies unchanged", async () => {
    const pending = deferred();
    mock.impersonate.mockReturnValue(pending.promise);
    await render(panel());
    await confirm("view");
    await render(panel({ target: { ...target, id: 73 } }));
    await act(async () =>
      pending.reject(new Error("Uncertain network result"))
    );
    expect(host.textContent).toContain("verify your own login");
    expect(window.location.pathname).toBe("/crm/agents");
  });
});
