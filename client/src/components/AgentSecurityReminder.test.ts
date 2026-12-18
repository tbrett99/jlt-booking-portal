// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  account: null as any,
  loading: false,
  error: null as Error | null,
  locked: false,
  location: "/dashboard",
  cookie: "",
  status: {} as any,
  passkeys: {} as any,
  statusRead: vi.fn(),
  passkeyRead: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden");
  }),
}));
vi.mock("wouter", async () => {
  const { createElement } = await import("react");
  return {
    useLocation: () => [mock.location, vi.fn()],
    Link: ({ children, ...props }: any) => createElement("a", props, children),
  };
});
vi.mock("@/contexts/PortalSessionContext", () => ({
  usePortalSessionLock: () => ({ locked: mock.locked, retainedUser: null }),
}));
vi.mock("@/lib/trpc", () => {
  const utils = {
    client: {
      mfa: { status: { query: mock.statusRead } },
      passkeys: { status: { query: mock.passkeyRead } },
    },
  };
  return {
    trpc: {
      useUtils: () => utils,
      auth: {
        me: {
          useQuery: () => ({
            data: mock.account,
            isLoading: mock.loading,
            error: mock.error,
          }),
        },
      },
    },
  };
});
import AgentSecurityReminder from "./AgentSecurityReminder";

let root: Root;
let container: HTMLDivElement;
let identity = 10000;
const AGENT = {
  id: 101,
  openId: "agent-test",
  name: "Test Agent",
  email: "agent@example.test",
  role: "agent",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
  loginMethod: "password",
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", mock.network);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  window.localStorage.clear();
  window.sessionStorage.clear();
  mock.account = { ...AGENT, id: ++identity };
  mock.loading = false;
  mock.error = null;
  mock.locked = false;
  mock.location = "/dashboard";
  mock.cookie = "";
  vi.spyOn(document, "cookie", "get").mockImplementation(() => mock.cookie);
  mock.status = {
    configured: true,
    enabled: false,
    canEnrol: true,
    agentEnrolmentAvailable: true,
    agentEnrolmentReminder: true,
    agentRolloutReminderEnabled: true,
    mandatory: false,
  };
  mock.passkeys = { available: true, canEnrol: true, credentials: [] };
  mock.statusRead.mockImplementation(async () => ({ ...mock.status }));
  mock.passkeyRead.mockImplementation(async () => ({ ...mock.passkeys }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  expect(mock.network).not.toHaveBeenCalled();
  expect(window.sessionStorage.length).toBe(0);
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () =>
    root.render(React.createElement(AgentSecurityReminder))
  );
}
const dialog = () => document.querySelector('[role="dialog"]');
function button(label: string) {
  return [...document.querySelectorAll("button")].find(
    item => item.textContent === label
  )!;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("actual all-agent security invitation", () => {
  it.each(["/", "/dashboard"])(
    "landing %s opens a dismissible setup prompt",
    async location => {
      mock.location = location;
      await render();
      expect(dialog()?.textContent).toContain("Protect your Portal account");
      expect(dialog()?.textContent).toContain("save your recovery codes");
      expect(dialog()?.textContent).toContain("optional passkeys");
      expect(dialog()?.textContent).toContain("continue using Portal today");
      expect(dialog()?.textContent).toContain("support@thejltgroup.co.uk");
      expect(dialog()?.querySelector('a[href="/security"]')?.textContent).toBe(
        "Set up now"
      );
      expect(mock.statusRead).toHaveBeenCalledTimes(1);
      expect(mock.passkeyRead).not.toHaveBeenCalled();
      expect(window.localStorage.length).toBe(1);
      expect(window.localStorage.getItem(window.localStorage.key(0)!)).toMatch(
        /^\d+$/
      );
    }
  );
  it("dismissal keeps existing work mounted and leaves a quiet setup link", async () => {
    await act(async () =>
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(AgentSecurityReminder),
          React.createElement(
            "main",
            null,
            React.createElement("input", { defaultValue: "unsaved answer" })
          )
        )
      )
    );
    const input = container.querySelector("input")!;
    input.value = "still typing";
    await act(async () => button("Remind me tomorrow").click());
    expect(dialog()).toBeNull();
    expect(container.querySelector("input")).toBe(input);
    expect(input.value).toBe("still typing");
    expect(container.querySelector("aside a")?.getAttribute("href")).toBe(
      "/security"
    );
  });
  it("close button quiets the prompt without navigating", async () => {
    await render();
    const close = [...dialog()!.querySelectorAll("button")].find(
      item => item.textContent === "Close"
    )!;
    await act(async () => close.click());
    expect(dialog()).toBeNull();
    expect(container.querySelector("aside")).not.toBeNull();
  });
  it.each([
    "/bookings/5374944",
    "/academy/course/25",
    "/messages",
    "/commissions",
  ])(
    "deep link %s gets a banner, never an interrupting modal",
    async location => {
      mock.location = location;
      await render();
      expect(dialog()).toBeNull();
      expect(container.textContent).toContain("Authenticator app");
      expect(window.localStorage.length).toBe(0);
    }
  );
  it("a timestamp quiets the popup only, never suppresses the setup link", async () => {
    window.localStorage.setItem(
      `portal-agent-security-invitation-v1:${mock.account.id}:authenticator`,
      String(Date.now())
    );
    await render();
    expect(dialog()).toBeNull();
    expect(container.querySelector('a[href="/security"]')).not.toBeNull();
  });
  it.each([
    "invalid",
    "-1",
    String(Date.now() + 100000),
    String(Date.now() - 25 * 60 * 60 * 1000),
  ])(
    "invalid, future or expired quiet timestamp %s cannot permanently hide invitations",
    async value => {
      window.localStorage.setItem(
        `portal-agent-security-invitation-v1:${mock.account.id}:authenticator`,
        value
      );
      await render();
      expect(dialog()).not.toBeNull();
    }
  );
  it("unavailable browser storage cannot block setup or existing content", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await render();
    expect(dialog()).not.toBeNull();
    await act(async () => button("Remind me tomorrow").click());
    expect(dialog()).toBeNull();
  });
  it.each([
    null,
    { role: "admin" },
    { role: "super_admin" },
    { role: "business_staff" },
    { isActive: false },
    { portalStatus: "onboarding" },
    { mustChangePassword: true },
    { loginMethod: "oauth" },
    { readOnly: true },
    { email: " 1T0PBSH3@mail.grokbot.com " },
    { supportImpersonation: { mode: "staff_support_v1" } },
    { id: 0 },
    { id: 1.5 },
  ])("ineligible identity %j makes no private reads", async patch => {
    mock.account = patch === null ? null : { ...mock.account, ...patch };
    await render();
    expect(container.innerHTML).toBe("");
    expect(dialog()).toBeNull();
    expect(mock.statusRead).not.toHaveBeenCalled();
  });
  it.each([
    "/security",
    "/login",
    "/reset-password",
    "/change-password",
    "/join/accept",
    "/oauth2/authorize",
  ])("sensitive route %s never mounts the reminder", async location => {
    mock.location = location;
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).not.toHaveBeenCalled();
  });
  it.each([
    { loading: true },
    { error: new Error("private-auth-error") },
    { locked: true },
    { cookie: "is_impersonating=1" },
  ])(
    "loading/error/lock/impersonation %j suppresses reminders",
    async patch => {
      Object.assign(mock, patch);
      await render();
      expect(container.innerHTML).toBe("");
      expect(mock.statusRead).not.toHaveBeenCalled();
    }
  );
  it.each([
    { configured: false },
    { canEnrol: false },
    { agentEnrolmentAvailable: false },
    { agentEnrolmentAvailable: undefined },
    { agentRolloutReminderEnabled: false },
    { agentRolloutReminderEnabled: undefined },
    { agentEnrolmentReminder: false },
    { agentEnrolmentReminder: undefined },
  ])(
    "server disabled, recovery or old release status %j fails quiet",
    async patch => {
      Object.assign(mock.status, patch);
      await render();
      expect(container.innerHTML).toBe("");
      expect(dialog()).toBeNull();
    }
  );
  it("status errors never expose private errors or block Portal", async () => {
    mock.statusRead.mockRejectedValue(new Error("PRIVATE-ERROR"));
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("identity change ignores the previous account's late response", async () => {
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    await render();
    mock.account = { ...mock.account, id: ++identity };
    mock.statusRead.mockResolvedValueOnce({
      ...mock.status,
      agentEnrolmentAvailable: false,
    });
    await render();
    await act(async () => late.resolve({ ...mock.status }));
    expect(dialog()).toBeNull();
    expect(container.innerHTML).toBe("");
  });
  it.each(["logout", "lock", "security", "role"])(
    "%s removes pending ownership and ignores late status",
    async change => {
      const late = deferred<any>();
      mock.statusRead.mockReturnValueOnce(late.promise);
      await render();
      if (change === "logout") mock.account = null;
      if (change === "lock") mock.locked = true;
      if (change === "security") mock.location = "/security";
      if (change === "role") mock.account.role = "admin";
      await render();
      await act(async () => late.resolve({ ...mock.status }));
      expect(dialog()).toBeNull();
      expect(container.innerHTML).toBe("");
    }
  );
  it("route change invalidates pending landing popup", async () => {
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    await render();
    mock.location = "/bookings/5374944";
    await render();
    await act(async () => late.resolve({ ...mock.status }));
    expect(dialog()).toBeNull();
    expect(container.querySelector("aside")).not.toBeNull();
  });
  it("rerenders, focus and elapsed time do not poll private status", async () => {
    mock.location = "/messages";
    await render();
    await render();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("disabled invitations also suppress the enabled agent's passkey read", async () => {
    Object.assign(mock.status, {
      enabled: true,
      agentRolloutReminderEnabled: false,
    });
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.passkeyRead).not.toHaveBeenCalled();
  });
  it("Authenticator-enabled agent gets only an optional passkey banner", async () => {
    Object.assign(mock.status, {
      enabled: true,
      agentEnrolmentReminder: false,
    });
    await render();
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain("Add an optional passkey");
    expect(container.querySelector('a[href="/security"]')?.textContent).toBe(
      "Add a passkey"
    );
    expect(mock.passkeyRead).toHaveBeenCalledTimes(1);
    await act(async () => button("Not now").click());
    expect(container.innerHTML).toBe("");
  });
  it.each([
    { credentials: [{ id: "existing" }] },
    { available: false },
    { canEnrol: false },
  ])(
    "existing or unavailable passkeys %j are not repeatedly prompted",
    async patch => {
      mock.status.enabled = true;
      Object.assign(mock.passkeys, patch);
      await render();
      expect(dialog()).toBeNull();
      expect(container.innerHTML).toBe("");
    }
  );
  it("a passkey read error remains quiet with no retry", async () => {
    mock.status.enabled = true;
    mock.passkeyRead.mockRejectedValue(new Error("PRIVATE-ERROR"));
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.passkeyRead).toHaveBeenCalledTimes(1);
  });
  it("late passkey response cannot render under a locked session", async () => {
    mock.status.enabled = true;
    const late = deferred<any>();
    mock.passkeyRead.mockReturnValueOnce(late.promise);
    await render();
    mock.locked = true;
    await render();
    await act(async () => late.resolve({ ...mock.passkeys }));
    expect(container.innerHTML).toBe("");
  });
});
