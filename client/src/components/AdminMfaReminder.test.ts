// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  account: null as any,
  loading: false,
  error: null as Error | null,
  location: "/dashboard",
  cookie: "",
  status: {} as any,
  statusRead: vi.fn(),
  authQuery: vi.fn(),
  qr: vi.fn(),
  network: vi.fn(() => {
    throw new Error("Network forbidden in offline reminder tests");
  }),
  invalidate: vi.fn(async () => {}),
}));
vi.mock("wouter", async () => {
  const { createElement } = await import("react");
  return {
    useLocation: () => [mock.location, vi.fn()],
    useSearch: () => "",
    Link: ({ children, ...props }: any) => createElement("a", props, children),
  };
});
vi.mock("qrcode", () => ({ default: { toDataURL: mock.qr } }));
vi.mock("@/lib/trpc", () => {
  const utils = {
    client: { mfa: { status: { query: mock.statusRead } } },
    auth: { me: { invalidate: mock.invalidate } },
  };
  return {
    trpc: {
      useUtils: () => utils,
      auth: {
        me: {
          useQuery: (...args: unknown[]) => {
            mock.authQuery(...args);
            return {
              data: mock.account,
              isLoading: mock.loading,
              error: mock.error,
            };
          },
        },
      },
    },
  };
});
import AdminMfaReminder from "./AdminMfaReminder";
import SecurityPage from "@/pages/SecurityPage";
const ADMIN = {
  id: 81,
  email: "admin@example.test",
  role: "admin",
  isActive: true,
  portalStatus: "active",
  mustChangePassword: false,
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/dashboard");
  // happy-dom can retain a Max-Age=0 cookie until the next millisecond.
  // Supply deterministic browser cookie text while testing the real parser.
  mock.cookie = "";
  vi.spyOn(document, "cookie", "get").mockImplementation(() => mock.cookie);
  mock.location = "/dashboard";
  mock.account = { ...ADMIN };
  mock.loading = false;
  mock.error = null;
  mock.status = {
    configured: true,
    enabled: false,
    canEnrol: true,
    mandatory: false,
    adminEnrolmentAvailable: true,
    adminEnrolmentReminder: true,
    recoveryCodesRemaining: 0,
    enabledAt: null,
  };
  mock.statusRead.mockImplementation(async () => ({ ...mock.status }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  expect(mock.network).not.toHaveBeenCalled();
  expect(window.localStorage.length).toBe(0);
  expect(window.sessionStorage.length).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(Page: React.ComponentType = AdminMfaReminder) {
  await act(async () => root.render(React.createElement(Page)));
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

describe("actual compact optional AdminMfaReminder", () => {
  it.each(["admin", "super_admin"])(
    "authenticated eligible %s gets compact Security link and no gate",
    async role => {
      mock.account.role = role;
      await act(async () =>
        root.render(
          React.createElement(
            React.Fragment,
            null,
            React.createElement(AdminMfaReminder),
            React.createElement("main", null, "Existing app content")
          )
        )
      );
      expect(container.textContent).toContain("Setup is optional.");
      expect(container.querySelector("a")?.getAttribute("href")).toBe(
        "/security"
      );
      expect(container.querySelector("aside")?.getAttribute("aria-label")).toBe(
        "Optional account protection"
      );
      expect(container.textContent).toContain("Existing app content");
      expect(container.querySelector('[role="dialog"]')).toBeNull();
      expect(container.querySelector("button")).toBeNull();
      expect(container.textContent?.toLowerCase()).not.toMatch(
        /mandatory|required|deadline/
      );
      expect(mock.statusRead).toHaveBeenCalledTimes(1);
      expect(mock.authQuery).toHaveBeenCalledWith(undefined, {
        retry: false,
        refetchOnWindowFocus: false,
      });
    }
  );
  it.each([
    null,
    { ...ADMIN, role: "agent" },
    { ...ADMIN, role: "staff" },
    { ...ADMIN, role: "business_staff" },
    { ...ADMIN, role: "ADMIN" },
    { ...ADMIN, isActive: false },
    { ...ADMIN, portalStatus: "paused" },
    { ...ADMIN, portalStatus: "pending" },
    { ...ADMIN, mustChangePassword: true },
    { ...ADMIN, readOnly: true },
    { ...ADMIN, email: " 1T0PBSH3@mail.grokbot.com " },
  ])(
    "no status read and no DOM for locally ineligible identity %j",
    async account => {
      mock.account = account;
      await render();
      expect(container.innerHTML).toBe("");
      expect(mock.statusRead).not.toHaveBeenCalled();
    }
  );
  it.each([{ loading: true }, { error: new Error("private-auth-error") }])(
    "auth loading/error suppresses status and reminder %j",
    async patch => {
      Object.assign(mock, patch);
      await render();
      expect(container.innerHTML).toBe("");
      expect(mock.statusRead).not.toHaveBeenCalled();
    }
  );
  it("impersonation cookie suppresses status reads even for an admin identity", async () => {
    mock.cookie = "other=value; is_impersonating=1";
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).not.toHaveBeenCalled();
  });
  it.each([
    { configured: false },
    { enabled: true },
    { canEnrol: false },
    { adminEnrolmentAvailable: false },
    { adminEnrolmentReminder: false },
    { adminEnrolmentAvailable: undefined },
    { adminEnrolmentReminder: undefined },
  ])(
    "server disabled/enrolled/ineligible or missing rollout status never renders %j",
    async patch => {
      Object.assign(mock.status, patch);
      await render();
      expect(container.innerHTML).toBe("");
      expect(mock.statusRead).toHaveBeenCalledTimes(1);
    }
  );
  it("query error silently hides reminder without blocking content or exposing errors", async () => {
    mock.statusRead.mockRejectedValue(new Error("PRIVATE-ERROR"));
    await act(async () =>
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(AdminMfaReminder),
          React.createElement("main", null, "App remains available")
        )
      )
    );
    expect(container.querySelector("aside")).toBeNull();
    expect(container.textContent).toBe("App remains available");
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("status is bounded with no timer polling, focus retry, or rerender refetch", async () => {
    vi.useFakeTimers();
    await render();
    await act(async () => {
      vi.advanceTimersByTime(60 * 60 * 1000);
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await render();
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("pending old-account status cannot show under a new admin account", async () => {
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    await render();
    mock.account = { ...ADMIN, id: 82 };
    mock.statusRead.mockResolvedValueOnce({
      ...mock.status,
      adminEnrolmentReminder: false,
    });
    await render();
    await act(async () => late.resolve({ ...mock.status }));
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
  });
  it("logout removes reminder and ignores late status", async () => {
    const late = deferred<any>();
    mock.statusRead.mockReturnValueOnce(late.promise);
    await render();
    mock.account = null;
    await render();
    await act(async () => late.resolve({ ...mock.status }));
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("fresh role demotion removes prior reminder without agent status reads", async () => {
    await render();
    expect(container.querySelector("aside")).not.toBeNull();
    mock.account = { ...ADMIN, role: "agent" };
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
  });
  it("Security page suppresses reminder and leaving after enrolment gets one fresh status", async () => {
    await render();
    expect(container.querySelector("aside")).not.toBeNull();
    mock.location = "/security";
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(1);
    mock.status.enabled = true;
    mock.status.adminEnrolmentReminder = false;
    mock.location = "/dashboard";
    await render();
    expect(container.innerHTML).toBe("");
    expect(mock.statusRead).toHaveBeenCalledTimes(2);
  });
});

describe("actual SecurityPage optional rollout labels and recovery guidance", () => {
  it("eligible admin rollout is labelled optional with clear lost-phone human recovery guidance", async () => {
    await render(SecurityPage);
    expect(container.textContent).toContain("Optional admin rollout");
    expect(container.textContent).toContain("Admin setup is optional");
    expect(container.textContent).not.toContain("Optional pilot");
    expect(container.textContent).toContain("unused recovery code");
    expect(container.textContent).toContain("support@thejltgroup.co.uk");
    expect(container.textContent).toContain("Identity checks are required");
    expect(container.textContent).toContain(
      "no self-service bypass or automatic MFA reset"
    );
    expect(container.textContent).toContain(
      "Never share your setup key, password or recovery codes"
    );
    expect(mock.qr).not.toHaveBeenCalled();
  });
  it("eligible explicit pilot without admin flag retains accurate optional pilot label", async () => {
    mock.status.adminEnrolmentAvailable = false;
    mock.status.adminEnrolmentReminder = false;
    await render(SecurityPage);
    expect(container.textContent).toContain("Optional pilot");
    expect(container.textContent).toContain("This pilot is optional");
    expect(container.textContent).not.toContain("Optional admin rollout");
  });
  it("ineligible/disabled account is not misleadingly labelled as pilot or admin enrolment", async () => {
    Object.assign(mock.status, {
      configured: false,
      canEnrol: false,
      adminEnrolmentAvailable: false,
      adminEnrolmentReminder: false,
    });
    await render(SecurityPage);
    expect(container.textContent).toContain("Optional protection");
    expect(container.textContent).toContain("existing sign-in is unchanged");
    expect(container.textContent).not.toContain("Optional pilot");
    expect(container.textContent).not.toContain("Optional admin rollout");
    expect(container.textContent).not.toContain("Set up authenticator");
  });
});
