// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  account: null as any,
  authError: null as Error | null,
  users: [] as any[],
  challenge: {} as any,
  challengeError: null as Error | null,
  challengeFetching: false,
  status: vi.fn(),
  reset: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  verify: vi.fn(),
  challengeRead: vi.fn(),
  authRead: vi.fn(),
  qr: vi.fn(),
  mutation: vi.fn(),
}));
vi.mock("qrcode", () => ({ default: { toDataURL: mock.qr } }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        mfaSupport: {
          status: { query: mock.status },
          reset: { mutate: mock.reset },
        },
        mfa: {
          beginRecovery: { mutate: mock.begin },
          confirmRecovery: { mutate: mock.confirm },
          cancelLogin: { mutate: mock.cancel },
          verifyLogin: { mutate: mock.verify },
          loginChallenge: { query: mock.challengeRead },
        },
        auth: { me: { query: mock.authRead } },
      },
      auth: { me: { setData: vi.fn(), invalidate: vi.fn(async () => {}) } },
      users: { list: { invalidate: vi.fn(async () => {}) } },
    }),
    auth: {
      me: {
        useQuery: () => ({
          data: mock.account,
          isLoading: false,
          error: mock.authError,
        }),
      },
      logout: {
        useMutation: () => ({
          isPending: false,
          error: null,
          mutateAsync: mock.mutation,
        }),
      },
    },
    users: new Proxy(
      {},
      {
        get: (_, key) =>
          key === "list"
            ? {
                useQuery: () => ({
                  data: {
                    items: mock.users,
                    total: mock.users.length,
                    totalPages: 1,
                  },
                  isLoading: false,
                }),
              }
            : {
                useMutation: () => ({
                  isPending: false,
                  mutate: mock.mutation,
                  mutateAsync: mock.mutation,
                }),
              },
      }
    ),
    mfa: {
      loginChallenge: {
        useQuery: () => ({
          data: mock.challenge,
          error: mock.challengeError,
          isLoading: false,
          isFetching: mock.challengeFetching,
          refetch: mock.challengeRead,
        }),
      },
    },
  },
}));

import MfaSupportPanel, { type MfaSupportActor } from "./MfaSupportPanel";
import MfaLoginChallenge from "../MfaLoginChallenge";
import AdminUsers from "@/pages/admin/AdminUsers";
import { PortalSessionContext } from "@/contexts/PortalSessionContext";

const admin: MfaSupportActor = {
  id: 47,
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
const target = {
  id: 72,
  name: "Synthetic Agent",
  email: "agent@example.test",
  role: "agent",
};
const status = (overrides = {}) => ({
  target: { ...target },
  enabled: true,
  version: 9,
  recoveryRequired: false,
  canReset: true,
  history: [],
  ...overrides,
});
const setup = () => ({
  enrolmentId: "R".repeat(43),
  secret: "PRIVATE-SEED",
  otpauthUri: "otpauth://totp/JLT?secret=PRIVATE-SEED",
  expiresAt: new Date(Date.now() + 60000),
});
let root: Root;
let container: HTMLDivElement;
const cancel = vi.fn();
const success = vi.fn();
const network = vi.fn(() => {
  throw new Error("Network is forbidden");
});
const downloaded = vi.fn();
let downloadHref = "";
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", network);
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      constructor() {
        network();
      }
    }
  );
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        network();
      }
    }
  );
  window.localStorage.clear();
  window.sessionStorage.clear();
  // happy-dom may retain Max-Age=0 through the same millisecond. Use an
  // explicitly past expiry so each test starts with no impersonation flag.
  document.cookie = "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  document.cookie =
    "is_impersonating=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  (window as any).happyDOM.setURL(
    "https://portal.thejltgroup.co.uk/admin/users"
  );
  window.history.replaceState(null, "", "/admin/users");
  mock.account = { ...admin };
  mock.authError = null;
  mock.users = [
    target,
    { ...target, id: 73, name: "Second Agent" },
    { ...target, id: 74, name: "Other Admin", role: "admin" },
    { ...target, ...admin, name: "Own account" },
  ].map(u => ({
    ...u,
    isActive: true,
    portalStatus: "active",
    createdAt: new Date("2026-01-01"),
    lastSignedIn: null,
  }));
  mock.challenge = {
    pending: true,
    recoveryRequired: true,
    expiresAt: new Date(Date.now() + 300000),
  };
  mock.challengeError = null;
  mock.challengeFetching = false;
  mock.status.mockImplementation(async ({ targetId }) =>
    status({ target: { ...target, id: targetId } })
  );
  mock.reset.mockResolvedValue({
    success: true,
    version: 10,
    recoveryRequired: true,
    notificationStatus: "accepted",
  });
  mock.begin.mockImplementation(async () => setup());
  mock.confirm.mockResolvedValue({
    success: true,
    recoveryCodes: ["PRIVATE-RECOVERY-ONE", "PRIVATE-RECOVERY-TWO"],
  });
  mock.cancel.mockResolvedValue({ success: true });
  mock.verify.mockResolvedValue({ success: true });
  mock.authRead.mockResolvedValue(null);
  mock.challengeRead.mockImplementation(async () => ({ ...mock.challenge }));
  mock.qr.mockResolvedValue("data:image/png;base64,LOCAL-QR");
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: downloaded.mockReturnValue("blob:local-only"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloadHref = this.href;
  });
  downloadHref = "";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(network).not.toHaveBeenCalled();
  for (const secret of [
    "PRIVATE-SEED",
    "PRIVATE-STAFF-PASSWORD",
    "PRIVATE-FACTOR",
    "PRIVATE-RECOVERY-ONE",
    "PRIVATE-SERVER-ERROR",
  ]) {
    expect(
      window.localStorage.getItem("manus-runtime-user-info") ?? ""
    ).not.toContain(secret);
    expect(JSON.stringify(Object.entries(window.sessionStorage))).not.toContain(
      secret
    );
    expect(document.body.innerHTML).not.toContain(secret);
  }
  expect(window.sessionStorage.length).toBe(0);
  vi.useRealTimers();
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
  props: Partial<React.ComponentProps<typeof MfaSupportPanel>> = {}
) =>
  React.createElement(MfaSupportPanel, {
    actor: mock.account,
    targetId: 72,
    targetRole: "agent",
    onClose: cancel,
    ...props,
  });
const login = (
  props: Partial<React.ComponentProps<typeof MfaLoginChallenge>> = {}
) =>
  React.createElement(MfaLoginChallenge, {
    onCancel: cancel,
    onSuccess: success,
    ...props,
  });
function button(text: string) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button")
  ).find(n => n.textContent?.trim() === text);
}
async function click(text: string) {
  expect(button(text), `${text}: ${container.textContent}`).toBeTruthy();
  await act(async () => button(text)!.click());
}
async function input(id: string, value: string) {
  const node = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `#${id}`
  )!;
  expect(node, id).toBeTruthy();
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
async function check(id: string) {
  await act(async () =>
    container.querySelector<HTMLInputElement>(`#${id}`)!.click()
  );
}
async function submit(id: string) {
  await act(async () =>
    container
      .querySelector(`#${id}`)!
      .closest("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );
}
function deferred<T = any>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function resetForm() {
  await render(panel());
  await click("Reset authenticator");
  await input(
    "mfa-support-reason",
    "Identity verified by approved support checks"
  );
  await input("mfa-support-password", "PRIVATE-STAFF-PASSWORD");
  await input("mfa-support-code", "123456");
  await check("mfa-support-identity");
  await check("mfa-support-confirm");
}
async function recoveryForm() {
  await render(login());
  await click("Set up replacement authenticator");
  await input("mfa-recovery-code", "654321");
}

describe("selected account support panel", () => {
  it("reads only its selected target and exposes no credentials", async () => {
    await render(panel());
    expect(mock.status).toHaveBeenCalledOnce();
    expect(mock.status).toHaveBeenCalledWith({ targetId: 72 });
    expect(container.textContent).toContain("Synthetic Agent");
    expect(container.textContent).toContain("agent@example.test");
    expect(container.textContent).toContain(
      "does not disable two-step protection"
    );
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it.each([
    { readOnly: true },
    { role: "agent" },
    { isActive: false },
    { portalStatus: "cancelled" },
    { mustChangePassword: true },
  ])("rejects ineligible actor %j without reading", async fields => {
    await render(panel({ actor: { ...admin, ...fields } }));
    expect(mock.status).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });
  it("never permits self, ordinary-admin staff targets, impersonation or lock", async () => {
    await render(panel({ targetId: admin.id }));
    await render(panel({ targetRole: "admin" }));
    await render(panel({ targetRole: "super_admin" }));
    await render(panel(), true);
    document.cookie = "is_impersonating=1";
    await render(panel());
    expect(mock.status).not.toHaveBeenCalled();
  });
  it("super-admins may select another staff account", async () => {
    mock.status.mockResolvedValueOnce(
      status({ target: { ...target, role: "super_admin" } })
    );
    await render(
      panel({
        actor: { ...admin, role: "super_admin" },
        targetRole: "super_admin",
      })
    );
    expect(mock.status).toHaveBeenCalledOnce();
    expect(button("Reset authenticator")).toBeTruthy();
  });
  it("requires identity, bounded reason and explicit consequences, then submits expected epoch and UUID once", async () => {
    await render(panel());
    await click("Reset authenticator");
    await input("mfa-support-password", "PRIVATE-STAFF-PASSWORD");
    await input("mfa-support-code", "123456");
    await input("mfa-support-reason", "too short");
    await submit("mfa-support-password");
    expect(mock.reset).not.toHaveBeenCalled();
    await input(
      "mfa-support-reason",
      "Identity verified by approved support checks"
    );
    await check("mfa-support-identity");
    await submit("mfa-support-password");
    expect(mock.reset).not.toHaveBeenCalled();
    const pending = deferred();
    mock.reset.mockReturnValueOnce(pending.promise);
    await check("mfa-support-confirm");
    await act(async () => {
      const form = container.querySelector("form")!;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mock.reset).toHaveBeenCalledOnce();
    expect(mock.reset).toHaveBeenCalledWith({
      targetId: 72,
      expectedVersion: 9,
      requestId: expect.stringMatching(
        /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
      ),
      reason: "Identity verified by approved support checks",
      password: "PRIVATE-STAFF-PASSWORD",
      code: "123456",
      identityConfirmed: true,
    });
    expect(container.querySelector("#mfa-support-password")).toBeNull();
    await act(async () =>
      pending.resolve({
        success: true,
        version: 10,
        recoveryRequired: true,
        notificationStatus: "accepted",
      })
    );
  });
  it("distinguishes committed reset from failed notification and never reports rollback", async () => {
    mock.reset.mockResolvedValueOnce({
      success: true,
      version: 10,
      recoveryRequired: true,
      notificationStatus: "failed",
    });
    await resetForm();
    await submit("mfa-support-password");
    expect(container.textContent).toContain("Authenticator reset committed");
    expect(container.textContent).toContain("notification email failed");
    expect(mock.reset).toHaveBeenCalledOnce();
  });
  it("reconciles uncertain reset by request identity without mutation retry", async () => {
    mock.reset.mockImplementationOnce(async input => {
      mock.status.mockResolvedValueOnce(
        status({
          version: 10,
          recoveryRequired: true,
          canReset: false,
          history: [
            {
              requestId: input.requestId,
              actorId: 47,
              createdAt: new Date(),
              reason: input.reason,
              notificationStatus: "failed",
            },
          ],
        })
      );
      throw new Error("PRIVATE-SERVER-ERROR");
    });
    await resetForm();
    await submit("mfa-support-password");
    expect(mock.reset).toHaveBeenCalledOnce();
    expect(mock.status).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Authenticator reset committed");
    expect(container.textContent).toContain("notification email failed");
    expect(container.textContent).not.toContain("PRIVATE-SERVER-ERROR");
  });
  it("blocks fresh action when uncertain reset cannot refresh and checks only on explicit refresh", async () => {
    await resetForm();
    mock.reset.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    mock.status.mockRejectedValueOnce(new Error("offline"));
    await submit("mfa-support-password");
    expect(button("Reset authenticator")).toBeUndefined();
    expect(container.textContent).toContain("outcome is unknown");
    await click("Refresh security status");
    expect(mock.reset).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("No reset has been retried");
  });
  it("cancels local fields without reset", async () => {
    await resetForm();
    await click("Cancel reset");
    expect(container.querySelector("#mfa-support-password")).toBeNull();
    expect(mock.reset).not.toHaveBeenCalled();
  });
  it.each(["actor", "target", "route", "lock", "unmount"])(
    "drops secret owner and ignores late reset on %s",
    async change => {
      const pending = deferred();
      mock.reset.mockReturnValueOnce(pending.promise);
      await resetForm();
      await submit("mfa-support-password");
      if (change === "actor")
        await render(panel({ actor: { ...admin, id: 48 } }));
      if (change === "target") await render(panel({ targetId: 73 }));
      if (change === "route")
        await act(async () =>
          window.history.pushState(null, "", "/admin/users?tab=other")
        );
      if (change === "lock") await render(panel(), true);
      if (change === "unmount") await render(React.createElement("div"));
      await act(async () =>
        pending.resolve({
          success: true,
          version: 10,
          recoveryRequired: true,
          notificationStatus: "failed",
        })
      );
      expect(container.textContent).not.toContain(
        "Authenticator reset committed"
      );
      expect(container.querySelector("#mfa-support-password")).toBeNull();
    }
  );
  it("rejects mismatched and malformed status rather than displaying another account", async () => {
    mock.status.mockResolvedValueOnce(
      status({ target: { ...target, id: 99 } })
    );
    await render(panel());
    expect(button("Reset authenticator")).toBeUndefined();
    expect(container.textContent).not.toContain(target.email);
  });
});

describe("real User Management selection integration", () => {
  it("does no per-row security reads and mounts only the selected account", async () => {
    // Non-agent account support stays here; agent support now opens CRM.
    mock.account = { ...admin, role: "super_admin" };
    mock.users = mock.users.slice(0, 2).map(user => ({ ...user, role: "admin" }));
    mock.status.mockImplementation(async ({ targetId }) =>
      status({ target: { ...target, id: targetId, role: "admin" } })
    );
    await render(React.createElement(AdminUsers));
    expect(mock.status).not.toHaveBeenCalled();
    const actions = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Security / Reset authenticator for"]'
    );
    expect(actions.length).toBe(2);
    await act(async () => actions[0].click());
    expect(mock.status).toHaveBeenCalledOnce();
    expect(mock.status).toHaveBeenLastCalledWith({ targetId: 72 });
    await act(async () => actions[1].click());
    expect(mock.status).toHaveBeenCalledTimes(2);
    expect(mock.status).toHaveBeenLastCalledWith({ targetId: 73 });
  });
  it("opens the selected agent CRM Security tab without reading private security state in the directory", async () => {
    await render(React.createElement(AdminUsers));
    const action = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Security / Reset authenticator for Synthetic Agent"]'
    );
    expect(action).toBeTruthy();
    await act(async () => action!.click());
    expect(window.location.pathname).toBe("/crm/agents");
    expect(new URLSearchParams(window.location.search).get("agent")).toBe("72");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("security");
    expect(mock.status).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Account security / Reset authenticator");
  });
  it("hides support actions from read-only actors", async () => {
    mock.account = { ...admin, readOnly: true };
    await render(React.createElement(AdminUsers));
    expect(
      container.querySelector(
        'button[aria-label^="Security / Reset authenticator for"]'
      )
    ).toBeNull();
    expect(mock.status).not.toHaveBeenCalled();
  });
});

describe("replacement authenticator in real MFA challenge", () => {
  it("only starts from valid pending recovery and generates local QR after explicit action", async () => {
    await render(login());
    expect(mock.begin).not.toHaveBeenCalled();
    expect(mock.qr).not.toHaveBeenCalled();
    expect(container.querySelector("#mfa-login-code")).toBeNull();
    await click("Set up replacement authenticator");
    expect(mock.begin.mock.calls[0]).toEqual([]);
    expect(mock.qr).toHaveBeenCalledWith(
      "otpauth://totp/JLT?secret=PRIVATE-SEED",
      expect.objectContaining({ width: 220 })
    );
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    await click("Show manual setup key");
    expect(container.textContent).toContain("PRIVATE-SEED");
    await click("Hide manual setup key");
    expect(container.textContent).not.toContain("PRIVATE-SEED");
  });
  it.each(["ordinary", "expired", "error"])(
    "does not begin recovery for %s challenge",
    async kind => {
      if (kind === "ordinary") delete mock.challenge.recoveryRequired;
      if (kind === "expired")
        mock.challenge.expiresAt = new Date(Date.now() - 1);
      if (kind === "error")
        mock.challengeError = new Error("PRIVATE-SERVER-ERROR");
      await render(login());
      expect(button("Set up replacement authenticator")).toBeUndefined();
      expect(mock.begin).not.toHaveBeenCalled();
      if (kind === "ordinary")
        expect(container.querySelector("#mfa-login-code")).toBeTruthy();
    }
  );
  it("keeps ordinary MFA verification unchanged", async () => {
    delete mock.challenge.recoveryRequired;
    await render(login());
    await input("mfa-login-code", "123456");
    await submit("mfa-login-code");
    expect(mock.verify).toHaveBeenCalledWith({ code: "123456" });
    expect(success).toHaveBeenCalledOnce();
    expect(mock.begin).not.toHaveBeenCalled();
  });
  it("confirms once, requires explicit download and saved acknowledgement before callback", async () => {
    await recoveryForm();
    await submit("mfa-recovery-code");
    expect(mock.confirm).toHaveBeenCalledWith({
      enrolmentId: "R".repeat(43),
      code: "654321",
    });
    expect(mock.confirm).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("PRIVATE-RECOVERY-ONE");
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(downloaded).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(button("Continue")!.disabled).toBe(true);
    expect(
      container.querySelector<HTMLInputElement>("#mfa-recovery-saved")!.disabled
    ).toBe(true);
    await click("Download recovery codes");
    expect(downloaded).toHaveBeenCalledOnce();
    expect(downloadHref).toBe("blob:local-only");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:local-only");
    expect(success).not.toHaveBeenCalled();
    await check("mfa-recovery-saved");
    await click("Continue");
    expect(success).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("PRIVATE-RECOVERY-ONE");
  });
  it("preserves once-only codes across a consumed challenge refresh and expiry", async () => {
    await recoveryForm();
    await submit("mfa-recovery-code");
    mock.challenge = { pending: false };
    await render(login());
    expect(container.textContent).toContain("PRIVATE-RECOVERY-ONE");
    expect(success).not.toHaveBeenCalled();
  });
  it("keeps confirmed codes after the original setup and login deadlines", async () => {
    vi.useFakeTimers();
    await recoveryForm();
    await submit("mfa-recovery-code");
    await act(async () => vi.advanceTimersByTime(301000));
    expect(container.textContent).toContain("PRIVATE-RECOVERY-ONE");
    expect(button("Continue")).toBeTruthy();
    expect(success).not.toHaveBeenCalled();
  });
  it("blocks duplicate confirmation while its RPC is pending", async () => {
    const pending = deferred();
    mock.confirm.mockReturnValueOnce(pending.promise);
    await recoveryForm();
    await act(async () => {
      const form = container.querySelector("form")!;
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    expect(mock.confirm).toHaveBeenCalledOnce();
    expect(container.querySelector("#mfa-recovery-code")).toBeNull();
    await act(async () =>
      pending.resolve({
        success: true,
        recoveryCodes: ["PRIVATE-RECOVERY-ONE"],
      })
    );
  });
  it("drops setup on challenge replacement instead of reusing the previous key", async () => {
    await recoveryForm();
    await click("Show manual setup key");
    mock.challenge = {
      ...mock.challenge,
      expiresAt: new Date(Date.now() + 600000),
    };
    await render(login());
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.querySelector("#mfa-recovery-code")).toBeNull();
    expect(container.textContent).toContain("no longer valid");
    expect(mock.confirm).not.toHaveBeenCalled();
  });
  it("discards late confirmation codes after the setup deadline", async () => {
    vi.useFakeTimers();
    const pending = deferred();
    mock.confirm.mockReturnValueOnce(pending.promise);
    await recoveryForm();
    await submit("mfa-recovery-code");
    await act(async () => vi.advanceTimersByTime(61000));
    await act(async () =>
      pending.resolve({
        success: true,
        recoveryCodes: ["PRIVATE-RECOVERY-ONE"],
      })
    );
    expect(container.textContent).not.toContain("PRIVATE-RECOVERY-ONE");
    expect(container.textContent).toContain("expired");
    expect(success).not.toHaveBeenCalled();
  });
  it("honors safe returnTo only after saved-code Continue", async () => {
    await render(login({ onSuccess: undefined, returnTo: "/my-calls?book=1" }));
    await click("Set up replacement authenticator");
    await input("mfa-recovery-code", "654321");
    await submit("mfa-recovery-code");
    expect(window.location.pathname).toBe("/admin/users");
    await click("Download recovery codes");
    await check("mfa-recovery-saved");
    await click("Continue");
    expect(window.location.pathname + window.location.search).toBe(
      "/my-calls?book=1"
    );
  });
  it("clears QR/manual key/code on expiry and ignores a late QR result", async () => {
    vi.useFakeTimers();
    const qr = deferred<string>();
    mock.qr.mockReturnValueOnce(qr.promise);
    await render(login());
    await click("Set up replacement authenticator");
    await click("Show manual setup key");
    await input("mfa-recovery-code", "654321");
    await act(async () => vi.advanceTimersByTime(61000));
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.querySelector("#mfa-recovery-code")).toBeNull();
    expect(container.textContent).toContain("expired");
    await act(async () => qr.resolve("data:image/png;base64,LATE-QR"));
    expect(container.querySelector("img")).toBeNull();
    expect(mock.confirm).not.toHaveBeenCalled();
  });
  it("cancels through parent routine while begin is pending and ignores its late secret", async () => {
    const begin = deferred();
    mock.begin.mockReturnValueOnce(begin.promise);
    await render(login());
    await click("Set up replacement authenticator");
    await click("Back to sign in");
    expect(mock.cancel).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => begin.resolve(setup()));
    expect(mock.qr).not.toHaveBeenCalled();
    expect(container.querySelector("#mfa-recovery-code")).toBeNull();
  });
  it("cancel invalidates a pending confirmation and prevents late callback or code display", async () => {
    const confirm = deferred();
    mock.confirm.mockReturnValueOnce(confirm.promise);
    await recoveryForm();
    await submit("mfa-recovery-code");
    await click("Back to sign in");
    await act(async () =>
      confirm.resolve({
        success: true,
        recoveryCodes: ["PRIVATE-RECOVERY-ONE"],
      })
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(success).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("PRIVATE-RECOVERY-ONE");
  });
  it("clears setup even if parent cancellation fails and permits only explicit cancel retry", async () => {
    mock.cancel.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    await recoveryForm();
    await click("Show manual setup key");
    await click("Back to sign in");
    expect(container.textContent).not.toContain("PRIVATE-SEED");
    expect(container.querySelector("#mfa-recovery-code")).toBeNull();
    expect(container.textContent).toContain(
      "Cancellation could not be confirmed"
    );
    expect(cancel).not.toHaveBeenCalled();
    await click("Back to sign in");
    expect(mock.cancel).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("checks fresh status after uncertain begin without automatically starting another setup", async () => {
    mock.begin.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    await render(login());
    await click("Set up replacement authenticator");
    expect(button("Set up replacement authenticator")).toBeUndefined();
    expect(mock.begin).toHaveBeenCalledOnce();
    await click("Check recovery sign-in status");
    expect(button("Start a new recovery setup")).toBeTruthy();
    expect(mock.begin).toHaveBeenCalledOnce();
  });
  it.each(["route", "lock", "unmount"])(
    "wipes recovery owner and ignores late secrets on %s",
    async change => {
      const begin = deferred();
      mock.begin.mockReturnValueOnce(begin.promise);
      await render(login());
      await click("Set up replacement authenticator");
      if (change === "route")
        await act(async () => window.history.pushState(null, "", "/other"));
      if (change === "lock") await render(login(), true);
      if (change === "unmount") await render(React.createElement("div"));
      await act(async () => begin.resolve(setup()));
      expect(mock.qr).not.toHaveBeenCalled();
      expect(container.querySelector("#mfa-recovery-code")).toBeNull();
    }
  );
  it("never retries uncertain confirmation and permits only fresh-status explicit new setup", async () => {
    mock.confirm.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    await recoveryForm();
    await submit("mfa-recovery-code");
    expect(container.textContent).toContain("outcome is uncertain");
    expect(mock.confirm).toHaveBeenCalledOnce();
    expect(button("Set up replacement authenticator")).toBeUndefined();
    mock.challengeRead.mockRejectedValueOnce(new Error("offline"));
    await click("Check recovery sign-in status");
    expect(container.textContent).toContain("status is unavailable");
    await click("Check recovery sign-in status");
    expect(button("Start a new recovery setup")).toBeTruthy();
    expect(mock.begin).toHaveBeenCalledOnce();
    await click("Start a new recovery setup");
    expect(mock.begin).toHaveBeenCalledTimes(2);
    expect(mock.confirm).toHaveBeenCalledOnce();
  });
  it("does not redirect if uncertain confirmation created a session without returned codes", async () => {
    mock.confirm.mockRejectedValueOnce(new Error("PRIVATE-SERVER-ERROR"));
    await recoveryForm();
    await submit("mfa-recovery-code");
    mock.challengeRead.mockResolvedValueOnce({ pending: false });
    mock.authRead.mockResolvedValueOnce({ id: 72 });
    await click("Check recovery sign-in status");
    expect(container.textContent).toContain(
      "once-only recovery codes were not received"
    );
    expect(button("Continue")).toBeUndefined();
    expect(button("Start a new recovery setup")).toBeUndefined();
    expect(success).not.toHaveBeenCalled();
    expect(mock.confirm).toHaveBeenCalledOnce();
  });
});
